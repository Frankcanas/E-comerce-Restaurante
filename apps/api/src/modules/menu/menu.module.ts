import {
  BadRequestException,
  Body,
  Controller,
  Delete,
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
  createCategorySchema,
  createDiscountSchema,
  createMenuItemSchema,
  updateMenuItemSchema,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CacheStoreService, RealtimeGateway } from '../realtime/realtime.module';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import { CurrentStaff, Roles, type StaffJwtPayload } from '../../common/auth.decorators';
import { findActiveHappyHours, getKitchenQueueByStation } from '../../common/restaurant-helpers';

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

    const [queueByStation, activeHhs] = await Promise.all([
      getKitchenQueueByStation(this.prisma, restaurantId, branchId),
      findActiveHappyHours(this.prisma, restaurantId, branchId),
    ]);
    const activePromotions = activeHhs.map((d) => ({
      id: d.id,
      name: d.name,
      type: d.type,
      value: d.value,
    }));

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

  async createCategory(
    restaurantId: string,
    branchId: string,
    input: { name: string; sortOrder: number; defaultStation: string },
  ) {
    const category = await this.prisma.menuCategory.create({
      data: {
        restaurantId,
        branchId,
        name: input.name.trim(),
        sortOrder: input.sortOrder,
        defaultStation: input.defaultStation,
      },
    });
    await this.invalidateCache(restaurantId, branchId);
    return category;
  }

  async updateItem(
    restaurantId: string,
    branchId: string,
    menuItemId: string,
    input: {
      categoryId?: string;
      name?: string;
      description?: string;
      priceCop?: number;
      taxType?: string;
      taxIncluded?: boolean;
      station?: string;
      prepTimeBaseMin?: number;
      allergens?: string[];
      imageUrl?: string;
      isAvailable?: boolean;
      stockQuantity?: number | null;
    },
  ) {
    const existing = await this.prisma.menuItem.findFirst({
      where: { id: menuItemId, restaurantId, branchId, active: true },
    });
    if (!existing) throw new NotFoundException('Plato no encontrado.');

    const updated = await this.prisma.menuItem.update({
      where: { id: menuItemId },
      data: {
        ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.priceCop !== undefined ? { priceCop: input.priceCop } : {}),
        ...(input.taxType !== undefined ? { taxType: input.taxType } : {}),
        ...(input.taxIncluded !== undefined ? { taxIncluded: input.taxIncluded } : {}),
        ...(input.station !== undefined ? { station: input.station } : {}),
        ...(input.prepTimeBaseMin !== undefined ? { prepTimeBaseMin: input.prepTimeBaseMin } : {}),
        ...(input.allergens !== undefined ? { allergensJson: JSON.stringify(input.allergens) } : {}),
        ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl } : {}),
        ...(input.isAvailable !== undefined ? { isAvailable: input.isAvailable } : {}),
        ...(input.stockQuantity !== undefined ? { stockQuantity: input.stockQuantity } : {}),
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

  async deleteItem(restaurantId: string, branchId: string, menuItemId: string) {
    const existing = await this.prisma.menuItem.findFirst({
      where: { id: menuItemId, restaurantId, branchId, active: true },
    });
    if (!existing) throw new NotFoundException('Plato no encontrado.');

    await this.prisma.menuItem.update({
      where: { id: menuItemId },
      data: { active: false, isAvailable: false },
    });
    await this.invalidateCache(restaurantId, branchId);
    return { ok: true };
  }

  async deleteDiscount(restaurantId: string, branchId: string, discountId: string) {
    const existing = await this.prisma.discountRule.findFirst({
      where: { id: discountId, restaurantId, branchId },
    });
    if (!existing) throw new NotFoundException('Promoción no encontrada.');
    await this.prisma.discountRule.update({
      where: { id: discountId },
      data: { active: false },
    });
    return { ok: true };
  }

  async listDiscounts(restaurantId: string, branchId: string) {
    return this.prisma.discountRule.findMany({
      where: { restaurantId, branchId, active: true },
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

  @Post('categories')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  createCategory(@CurrentStaff() user: StaffJwtPayload, @Body() body: unknown) {
    const parsed = createCategorySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.menuService.createCategory(user.restaurantId, user.branchId, parsed.data);
  }

  @Post('items')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  createItem(@CurrentStaff() user: StaffJwtPayload, @Body() body: unknown) {
    const parsed = createMenuItemSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.menuService.createItem(user.restaurantId, user.branchId, parsed.data);
  }

  @Patch('items/:id')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  updateItem(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = updateMenuItemSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.menuService.updateItem(user.restaurantId, user.branchId, id, parsed.data);
  }

  @Delete('items/:id')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  deleteItem(@CurrentStaff() user: StaffJwtPayload, @Param('id') id: string) {
    return this.menuService.deleteItem(user.restaurantId, user.branchId, id);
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

  @Delete('discounts/:id')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  deleteDiscount(@CurrentStaff() user: StaffJwtPayload, @Param('id') id: string) {
    return this.menuService.deleteDiscount(user.restaurantId, user.branchId, id);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [MenuController],
  providers: [MenuService],
  exports: [MenuService],
})
export class MenuModule {}
