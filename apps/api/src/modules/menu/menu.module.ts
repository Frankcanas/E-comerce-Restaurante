import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  calculateItemPrepEta,
  createDiscountSchema,
  createMenuItemSchema,
  isHappyHourActive,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CacheStoreService, RealtimeGateway } from '../realtime/realtime.module';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import { CurrentStaff, Roles, type StaffJwtPayload } from '../../common/auth.decorators';

@Injectable()
export class MenuService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheStoreService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async getPublicMenu(restaurantId: string, branchId: string) {
    const cacheKey = `menu_catalog:${restaurantId}:${branchId}`;
    let catalog = await this.cache.getJson<{
      categories: Array<{
        id: string;
        name: string;
        sortOrder: number;
        defaultStation: string;
      }>;
      items: Array<{
        id: string;
        categoryId: string;
        name: string;
        description: string;
        priceCop: number;
        taxType: string;
        taxIncluded: boolean;
        station: string;
        prepTimeBaseMin: number;
        allergens: string[];
        modifiers: Array<{
          name: string;
          required: boolean;
          options: Array<{ name: string; extraPriceCop: number }>;
        }>;
        imageUrl: string;
        isAvailable: boolean;
        stockQuantity: number | null;
      }>;
    }>(cacheKey);

    if (!catalog) {
      const [categories, items] = await Promise.all([
        this.prisma.menuCategory.findMany({
          where: { restaurantId, branchId, active: true },
          orderBy: { sortOrder: 'asc' },
        }),
        this.prisma.menuItem.findMany({
          where: { restaurantId, branchId, active: true },
          orderBy: { name: 'asc' },
        }),
      ]);

      catalog = {
        categories: categories.map((c) => ({
          id: c.id,
          name: c.name,
          sortOrder: c.sortOrder,
          defaultStation: c.defaultStation,
        })),
        items: items.map((i) => ({
          id: i.id,
          categoryId: i.categoryId,
          name: i.name,
          description: i.description,
          priceCop: i.priceCop,
          taxType: i.taxType,
          taxIncluded: i.taxIncluded,
          station: i.station,
          prepTimeBaseMin: i.prepTimeBaseMin,
          allergens: JSON.parse(i.allergensJson || '[]'),
          modifiers: JSON.parse(i.modifiersJson || '[]'),
          imageUrl: i.imageUrl,
          isAvailable: i.isAvailable,
          stockQuantity: i.stockQuantity,
        })),
      };

      await this.cache.setJson(cacheKey, catalog, 60);
    }

    // Calcular carga activa en cocina por estación para tiempos dinámicos (US-06)
    const activeKitchenItems = await this.prisma.orderItem.groupBy({
      by: ['station'],
      where: {
        tableSession: { restaurantId, branchId },
        status: { in: ['RECEIVED', 'PREPARING'] },
      },
      _count: { _all: true },
    });

    const queueByStation: Record<string, number> = {};
    for (const row of activeKitchenItems) {
      queueByStation[row.station] = row._count._all;
    }

    // Consultar promociones Happy Hour activas
    const discounts = await this.prisma.discountRule.findMany({
      where: { restaurantId, branchId, active: true },
    });
    const activePromotions = discounts
      .filter((d) => {
        if (!d.isHappyHour) return false;
        if (!d.startTime || !d.endTime) return false;
        const days = JSON.parse(d.daysOfWeekJson || '[]') as number[];
        return isHappyHourActive({ daysOfWeek: days, startTime: d.startTime, endTime: d.endTime });
      })
      .map((d) => ({ id: d.id, name: d.name, type: d.type, value: d.value }));

    return {
      categories: catalog.categories,
      activePromotions,
      items: catalog.items.map((item) => {
        const queued = queueByStation[item.station] ?? 0;
        const eta = calculateItemPrepEta(item.prepTimeBaseMin, queued);
        return {
          ...item,
          ...eta,
        };
      }),
    };
  }

  async invalidateCache(restaurantId: string, branchId: string) {
    await this.cache.del(`menu_catalog:${restaurantId}:${branchId}`);
  }

  async toggleAvailability(
    restaurantId: string,
    branchId: string,
    menuItemId: string,
    isAvailable: boolean,
    stockQuantity?: number | null,
  ) {
    const existing = await this.prisma.menuItem.findFirst({
      where: { id: menuItemId, restaurantId, branchId },
    });
    if (!existing) throw new NotFoundException('Plato no encontrado.');

    const updated = await this.prisma.menuItem.update({
      where: { id: menuItemId },
      data: {
        isAvailable,
        ...(stockQuantity !== undefined ? { stockQuantity } : {}),
      },
    });
    await this.invalidateCache(restaurantId, branchId);
    this.realtime.emitMenuAvailability(restaurantId, branchId, {
      menuItemId: updated.id,
      isAvailable: updated.isAvailable,
      stockQuantity: updated.stockQuantity,
    });
    return updated;
  }

  async createItem(
    restaurantId: string,
    branchId: string,
    input: {
      categoryId: string;
      name: string;
      description: string;
      priceCop: number;
      taxType: string;
      taxIncluded: boolean;
      station: string;
      prepTimeBaseMin: number;
      allergens: string[];
      imageUrl?: string;
      stockQuantity?: number | null;
    },
  ) {
    const item = await this.prisma.menuItem.create({
      data: {
        restaurantId,
        branchId,
        categoryId: input.categoryId,
        name: input.name,
        description: input.description,
        priceCop: input.priceCop,
        taxType: input.taxType,
        taxIncluded: input.taxIncluded,
        station: input.station,
        prepTimeBaseMin: input.prepTimeBaseMin,
        allergensJson: JSON.stringify(input.allergens),
        imageUrl: input.imageUrl ?? '',
        stockQuantity: input.stockQuantity ?? null,
      },
    });
    await this.invalidateCache(restaurantId, branchId);
    return item;
  }

  async listDiscounts(restaurantId: string, branchId: string) {
    return this.prisma.discountRule.findMany({
      where: { restaurantId, branchId },
      orderBy: { name: 'asc' },
    });
  }

  async createDiscount(
    restaurantId: string,
    branchId: string,
    input: {
      name: string;
      code?: string | null;
      type: 'PERCENT' | 'FIXED_AMOUNT';
      value: number;
      maxDiscountCop?: number | null;
      isHappyHour: boolean;
      daysOfWeek: number[];
      startTime?: string | null;
      endTime?: string | null;
      maxUses?: number | null;
    },
  ) {
    return this.prisma.discountRule.create({
      data: {
        restaurantId,
        branchId,
        name: input.name,
        code: input.code ? input.code.trim().toUpperCase() : null,
        type: input.type,
        value: input.value,
        maxDiscountCop: input.maxDiscountCop ?? null,
        isHappyHour: input.isHappyHour,
        daysOfWeekJson: JSON.stringify(input.daysOfWeek),
        startTime: input.startTime ?? null,
        endTime: input.endTime ?? null,
        maxUses: input.maxUses ?? null,
      },
    });
  }
}

@Controller('api/menu')
export class MenuController {
  constructor(private readonly menuService: MenuService) {}

  @Get('public')
  getPublicMenu(
    @Query('restaurantId') restaurantId = 'rest_brasa_dorada',
    @Query('branchId') branchId = 'branch_zona_g',
  ) {
    return this.menuService.getPublicMenu(restaurantId, branchId);
  }

  @Patch(':id/availability')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'KDS', 'RECEPTION')
  toggleAvailability(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('id') id: string,
    @Body() body: { isAvailable?: boolean; stockQuantity?: number | null },
  ) {
    if (typeof body?.isAvailable !== 'boolean') {
      throw new BadRequestException('isAvailable (boolean) es obligatorio.');
    }
    return this.menuService.toggleAvailability(
      user.restaurantId,
      user.branchId,
      id,
      body.isAvailable,
      body.stockQuantity,
    );
  }

  @Post('items')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  createItem(@CurrentStaff() user: StaffJwtPayload, @Body() body: unknown) {
    const parsed = createMenuItemSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.menuService.createItem(user.restaurantId, user.branchId, parsed.data);
  }

  @Get('discounts')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  listDiscounts(@CurrentStaff() user: StaffJwtPayload) {
    return this.menuService.listDiscounts(user.restaurantId, user.branchId);
  }

  @Post('discounts')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  createDiscount(@CurrentStaff() user: StaffJwtPayload, @Body() body: unknown) {
    const parsed = createDiscountSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.menuService.createDiscount(user.restaurantId, user.branchId, parsed.data);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [MenuController],
  providers: [MenuService],
  exports: [MenuService],
})
export class MenuModule {}
