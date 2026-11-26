import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpException,
  HttpStatus,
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
  assistanceRequestSchema,
  canTransitionOrderItem,
  updateOrderItemStatusSchema,
  type AssistanceType,
  type OrderItemStatus,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CacheStoreService, RealtimeGateway } from '../realtime/realtime.module';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import { GuestAuthGuard, SessionsModule } from '../sessions/sessions.module';
import {
  CurrentGuest,
  CurrentStaff,
  Roles,
  type GuestSessionJwtPayload,
  type StaffJwtPayload,
} from '../../common/auth.decorators';

@Injectable()
export class KdsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheStoreService,
    private readonly realtime: RealtimeGateway,
  ) {}

  async getKdsSnapshot(restaurantId: string, branchId: string, station?: string) {
    const items = await this.prisma.orderItem.findMany({
      where: {
        tableSession: { restaurantId, branchId, status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
        status: { in: ['RECEIVED', 'PREPARING', 'READY'] },
        ...(station && station !== 'ALL' ? { station } : {}),
      },
      include: {
        orderRound: true,
        tableSession: { include: { table: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const menuItems = await this.prisma.menuItem.findMany({
      where: { restaurantId, branchId, active: true },
      select: { id: true, prepTimeBaseMin: true },
    });
    const prepMap = new Map(menuItems.map((m) => [m.id, m.prepTimeBaseMin]));

    return items.map((item) => ({
      id: item.id,
      orderRoundId: item.orderRoundId,
      roundNumber: item.orderRound.roundNumber,
      tableId: item.tableSession.tableId,
      tableNumber: item.tableSession.table.number,
      zone: item.tableSession.table.zone,
      itemName: item.itemName,
      participantAlias: item.participantAlias,
      station: item.station,
      quantity: item.quantity,
      modifiers: JSON.parse(item.modifiersJson || '[]'),
      notes: item.notes,
      status: item.status,
      prepTimeTargetMin: prepMap.get(item.menuItemId) ?? 15,
      createdAt: item.createdAt,
      readyAt: item.readyAt,
    }));
  }

  async updateItemStatus(
    staff: StaffJwtPayload,
    itemId: string,
    nextStatus: OrderItemStatus,
  ) {
    const item = await this.prisma.orderItem.findFirst({
      where: {
        id: itemId,
        tableSession: { restaurantId: staff.restaurantId, branchId: staff.branchId },
      },
      include: { tableSession: { include: { table: true } } },
    });
    if (!item) throw new NotFoundException('Ítem no encontrado.');

    if (!canTransitionOrderItem(item.status as OrderItemStatus, nextStatus)) {
      throw new BadRequestException(`Transición inválida: ${item.status} -> ${nextStatus}`);
    }

    const updated = await this.prisma.orderItem.update({
      where: { id: item.id },
      data: {
        status: nextStatus,
        ...(nextStatus === 'READY' ? { readyAt: new Date() } : {}),
        ...(nextStatus === 'DELIVERED' ? { deliveredAt: new Date() } : {}),
      },
    });

    this.realtime.emitOrderItemStatus(
      staff.restaurantId,
      staff.branchId,
      item.tableSessionId,
      item.station,
      {
        orderItemId: updated.id,
        tableId: item.tableSession.tableId,
        tableNumber: item.tableSession.table.number,
        itemName: updated.itemName,
        station: updated.station,
        status: updated.status,
        readyAt: updated.readyAt,
        deliveredAt: updated.deliveredAt,
      },
    );

    return updated;
  }

  async getWaiterQueue(restaurantId: string, branchId: string) {
    const [readyItems, cleaningTables, paymentPendingTables, assistanceRequests] = await Promise.all([
      this.prisma.orderItem.findMany({
        where: {
          tableSession: { restaurantId, branchId, status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
          status: 'READY',
        },
        include: { tableSession: { include: { table: true } }, orderRound: true },
        orderBy: { readyAt: 'asc' },
      }),
      this.prisma.table.findMany({
        where: { restaurantId, branchId, active: true, status: 'CLEANING' },
        orderBy: { number: 'asc' },
      }),
      this.prisma.tableSession.findMany({
        where: { restaurantId, branchId, status: 'PAYMENT_PENDING' },
        include: { table: true, payments: { orderBy: { createdAt: 'desc' }, take: 1 } },
      }),
      this.cache.listAssistanceRequests(restaurantId, branchId),
    ]);

    return {
      readyItems: readyItems.map((i) => ({
        id: i.id,
        tableNumber: i.tableSession.table.number,
        zone: i.tableSession.table.zone,
        station: i.station,
        itemName: i.itemName,
        quantity: i.quantity,
        roundNumber: i.orderRound.roundNumber,
        readyAt: i.readyAt,
      })),
      cleaningTables,
      paymentPendingTables,
      assistanceRequests,
    };
  }

  async requestAssistance(guest: GuestSessionJwtPayload, type: AssistanceType) {
    const allowed = await this.cache.checkCooldown(
      `assist:${guest.sessionId}:${type}`,
      60,
    );
    if (!allowed) {
      throw new HttpException(
        'Ya enviamos esta solicitud hace unos segundos. El mesero va en camino.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const session = await this.prisma.tableSession.findUnique({
      where: { id: guest.sessionId },
      include: { table: true },
    });

    const payload = {
      id: `ast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      sessionId: guest.sessionId,
      tableId: guest.tableId,
      tableNumber: session?.table.number ?? 'Mesa',
      zone: session?.table.zone ?? '',
      type,
      alias: guest.alias,
      createdAt: new Date().toISOString(),
    };
    await this.cache.addAssistanceRequest(guest.restaurantId, guest.branchId, payload);
    this.realtime.emitAssistance(guest.restaurantId, guest.branchId, payload);
    return { ok: true, ...payload };
  }

  async resolveAssistance(staff: StaffJwtPayload, requestId: string) {
    await this.cache.resolveAssistanceRequest(staff.restaurantId, staff.branchId, requestId);
    this.realtime.emitAssistance(staff.restaurantId, staff.branchId, { resolvedId: requestId });
    return { ok: true, resolvedId: requestId };
  }
}

@Controller('api/kds')
export class KdsController {
  constructor(private readonly kdsService: KdsService) {}

  @Get('snapshot')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'KDS', 'RECEPTION')
  snapshot(@CurrentStaff() staff: StaffJwtPayload, @Query('station') station?: string) {
    return this.kdsService.getKdsSnapshot(staff.restaurantId, staff.branchId, station);
  }

  @Patch('items/:id/status')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'KDS', 'WAITER', 'RECEPTION')
  updateStatus(
    @CurrentStaff() staff: StaffJwtPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = updateOrderItemStatusSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.kdsService.updateItemStatus(staff, id, parsed.data.status);
  }

  @Get('waiter-queue')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'WAITER', 'RECEPTION')
  waiterQueue(@CurrentStaff() staff: StaffJwtPayload) {
    return this.kdsService.getWaiterQueue(staff.restaurantId, staff.branchId);
  }

  @Post('assistance')
  @UseGuards(GuestAuthGuard)
  requestAssistance(@CurrentGuest() guest: GuestSessionJwtPayload, @Body() body: unknown) {
    const parsed = assistanceRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.kdsService.requestAssistance(guest, parsed.data.type);
  }

  @Post('assistance/:id/resolve')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'WAITER', 'RECEPTION')
  resolveAssistance(@CurrentStaff() staff: StaffJwtPayload, @Param('id') id: string) {
    return this.kdsService.resolveAssistance(staff, id);
  }
}

@Module({
  imports: [AuthModule, SessionsModule],
  controllers: [KdsController],
  providers: [KdsService],
  exports: [KdsService],
})
export class KdsModule {}
