import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { cancelOrderItemSchema, confirmRoundSchema } from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CacheStoreService, RealtimeGateway } from '../realtime/realtime.module';
import { AuditService } from '../audit/audit.module';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import { CartModule, CartService } from '../cart/cart.module';
import { MenuModule, MenuService } from '../menu/menu.module';
import { GuestAuthGuard, SessionsModule, SessionsService } from '../sessions/sessions.module';
import {
  CurrentGuest,
  CurrentStaff,
  Roles,
  type GuestSessionJwtPayload,
  type StaffJwtPayload,
} from '../../common/auth.decorators';

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheStoreService,
    private readonly cartService: CartService,
    private readonly sessionsService: SessionsService,
    private readonly menuService: MenuService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
  ) {}

  async confirmRound(
    guest: GuestSessionJwtPayload,
    expectedCartVersion: number,
    idempotencyKey: string,
    couponCode?: string,
  ) {
    return this.cache.withLock(`cart:${guest.sessionId}`, 8000, async () => {
      // 1. Idempotencia: si ya existe la ronda con la misma llave, retornarla sin duplicar
      const existingRound = await this.prisma.orderRound.findUnique({
        where: { idempotencyKey },
        include: { items: true },
      });
      if (existingRound) {
        return { round: existingRound, deduplicated: true };
      }

      const cart = await this.cartService.getCart(guest.sessionId);
      if (cart.version !== expectedCartVersion) {
        throw new ConflictException({
          message: 'El carrito cambió antes de confirmar. Revisa los ítems actualizados.',
          currentCart: cart,
        });
      }
      if (cart.items.length === 0) {
        throw new BadRequestException('El carrito está vacío.');
      }

      if (couponCode) {
        await this.sessionsService.applyCoupon(guest.sessionId, couponCode);
      }

      const session = await this.prisma.tableSession.findUnique({
        where: { id: guest.sessionId },
        include: { table: true },
      });
      if (!session || session.status === 'CLOSED' || session.status === 'CANCELLED') {
        throw new BadRequestException('La sesión de mesa está cerrada.');
      }

      let stockInvalidated = false;

      const round = await this.prisma.$transaction(async (tx) => {
        const roundCount = await tx.orderRound.count({
          where: { tableSessionId: session.id },
        });

        const createdRound = await tx.orderRound.create({
          data: {
            restaurantId: guest.restaurantId,
            branchId: guest.branchId,
            tableSessionId: session.id,
            roundNumber: roundCount + 1,
            idempotencyKey,
          },
        });

        for (const entry of cart.items) {
          const dbItem = await tx.menuItem.findFirst({
            where: {
              id: entry.menuItemId,
              restaurantId: guest.restaurantId,
              branchId: guest.branchId,
              active: true,
            },
          });
          if (!dbItem || !dbItem.isAvailable) {
            throw new BadRequestException(
              `El plato "${entry.itemName}" acaba de agotarse. Retíralo del carrito para continuar.`,
            );
          }

          if (dbItem.stockQuantity !== null) {
            const updatedCount = await tx.menuItem.updateMany({
              where: { id: dbItem.id, stockQuantity: { gte: entry.quantity } },
              data: { stockQuantity: { decrement: entry.quantity } },
            });
            if (updatedCount.count === 0) {
              throw new BadRequestException(
                `Stock insuficiente para "${dbItem.name}".`,
              );
            }
            const refreshed = await tx.menuItem.findUnique({ where: { id: dbItem.id } });
            if (refreshed && refreshed.stockQuantity === 0) {
              await tx.menuItem.update({
                where: { id: dbItem.id },
                data: { isAvailable: false },
              });
              stockInvalidated = true;
            }
          }

          await tx.orderItem.create({
            data: {
              orderRoundId: createdRound.id,
              tableSessionId: session.id,
              menuItemId: dbItem.id,
              itemName: dbItem.name,
              participantAlias: entry.participantAlias,
              station: dbItem.station,
              quantity: entry.quantity,
              unitPriceCop: dbItem.priceCop,
              modifiersTotalCop: entry.modifiersTotalCop,
              modifiersJson: JSON.stringify(entry.modifiers),
              notes: entry.notes,
              taxType: dbItem.taxType,
              taxIncluded: dbItem.taxIncluded,
              status: 'RECEIVED',
            },
          });
        }

        if (session.status === 'PAYMENT_PENDING') {
          await tx.tableSession.update({
            where: { id: session.id },
            data: { status: 'OPEN' },
          });
          await tx.table.update({
            where: { id: session.tableId },
            data: { status: 'OCCUPIED' },
          });
        }

        return tx.orderRound.findUniqueOrThrow({
          where: { id: createdRound.id },
          include: { items: true },
        });
      });

      if (stockInvalidated) {
        await this.menuService.invalidateCache(guest.restaurantId, guest.branchId);
      }

      await this.cartService.resetCartAfterRound(guest.sessionId, cart.version + 1);
      const updatedSession = await this.sessionsService.recalculateSessionTotals(guest.sessionId);

      const stations = Array.from(new Set(round.items.map((i) => i.station)));
      this.realtime.emitOrderRoundCreated(
        guest.restaurantId,
        guest.branchId,
        guest.sessionId,
        stations,
        {
          roundId: round.id,
          roundNumber: round.roundNumber,
          tableId: session.tableId,
          tableNumber: session.table.number,
          items: round.items,
          sessionTotals: {
            totalCop: updatedSession.totalCop,
            balanceCop: updatedSession.balanceCop,
          },
        },
      );

      return { round, session: updatedSession };
    });
  }

  async cancelOrComplimentaryItem(
    staff: StaffJwtPayload,
    orderItemId: string,
    reason: string,
    isComplimentary: boolean,
  ) {
    const item = await this.prisma.orderItem.findFirst({
      where: {
        id: orderItemId,
        tableSession: { restaurantId: staff.restaurantId, branchId: staff.branchId },
      },
      include: { tableSession: true },
    });
    if (!item) throw new NotFoundException('Ítem de comanda no encontrado.');
    if (item.status === 'CANCELLED') {
      throw new BadRequestException('El ítem ya fue anulado previamente.');
    }

    const updated = await this.prisma.orderItem.update({
      where: { id: item.id },
      data: isComplimentary
        ? { isComplimentary: true, cancelReason: reason, cancelledByUserId: staff.sub }
        : {
            status: 'CANCELLED',
            cancelReason: reason,
            cancelledByUserId: staff.sub,
          },
    });

    // Si se anula antes de iniciar preparación en cocina, restituir inventario atómicamente
    if (!isComplimentary && item.status === 'RECEIVED') {
      const menuItem = await this.prisma.menuItem.findUnique({ where: { id: item.menuItemId } });
      if (menuItem && menuItem.stockQuantity !== null) {
        const restored = await this.prisma.menuItem.update({
          where: { id: menuItem.id },
          data: {
            stockQuantity: { increment: item.quantity },
            isAvailable: true,
          },
        });
        await this.menuService.invalidateCache(staff.restaurantId, staff.branchId);
        this.realtime.emitMenuAvailability(staff.restaurantId, staff.branchId, {
          menuItemId: restored.id,
          isAvailable: restored.isAvailable,
          stockQuantity: restored.stockQuantity,
        });
      }
    }

    await this.audit.record({
      restaurantId: staff.restaurantId,
      branchId: staff.branchId,
      actorUserId: staff.sub,
      actorRole: staff.role,
      action: isComplimentary ? 'COMPLIMENTARY' : 'ITEM_CANCELLED',
      entityType: 'OrderItem',
      entityId: item.id,
      reason,
      metadata: {
        itemName: item.itemName,
        quantity: item.quantity,
        unitPriceCop: item.unitPriceCop,
        tableSessionId: item.tableSessionId,
      },
    });

    const session = await this.sessionsService.recalculateSessionTotals(item.tableSessionId);

    this.realtime.emitOrderItemStatus(
      staff.restaurantId,
      staff.branchId,
      item.tableSessionId,
      item.station,
      {
        orderItemId: updated.id,
        status: updated.status,
        isComplimentary: updated.isComplimentary,
        cancelReason: reason,
        balanceCop: session.balanceCop,
      },
    );

    return { item: updated, session };
  }
}

@Controller('api/orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  @Post('confirm-round')
  @UseGuards(GuestAuthGuard)
  confirmRound(@CurrentGuest() guest: GuestSessionJwtPayload, @Body() body: unknown) {
    const parsed = confirmRoundSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.ordersService.confirmRound(
      guest,
      parsed.data.expectedCartVersion,
      parsed.data.idempotencyKey,
      parsed.data.couponCode,
    );
  }

  @Post('items/:id/cancel')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  cancelItem(
    @CurrentStaff() staff: StaffJwtPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = cancelOrderItemSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.ordersService.cancelOrComplimentaryItem(
      staff,
      id,
      parsed.data.reason,
      parsed.data.isComplimentary,
    );
  }
}

@Module({
  imports: [AuthModule, SessionsModule, CartModule, MenuModule],
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
