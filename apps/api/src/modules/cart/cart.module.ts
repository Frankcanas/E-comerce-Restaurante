import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Post,
  UseGuards,
} from '@nestjs/common';
import crypto from 'node:crypto';
import { cartMutationSchema } from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import {
  CacheStoreService,
  type CartItemEntry,
  type SessionCartState,
  RealtimeGateway,
} from '../realtime/realtime.module';
import { SessionsModule, GuestAuthGuard } from '../sessions/sessions.module';
import { CurrentGuest, type GuestSessionJwtPayload } from '../../common/auth.decorators';

@Injectable()
export class CartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheStoreService,
    private readonly realtime: RealtimeGateway,
  ) {}

  private cartKey(sessionId: string) {
    return `cart:${sessionId}`;
  }

  async getCart(sessionId: string): Promise<SessionCartState & { subtotalCop: number }> {
    const stored = await this.cache.getJson<SessionCartState>(this.cartKey(sessionId));
    const state = stored ?? { version: 0, items: [] };
    const subtotalCop = state.items.reduce(
      (acc, i) => acc + (i.unitPriceCop + i.modifiersTotalCop) * i.quantity,
      0,
    );
    return { ...state, subtotalCop };
  }

  async mutateCart(
    sessionId: string,
    restaurantId: string,
    branchId: string,
    input: {
      action: 'ADD' | 'UPDATE_QTY' | 'REMOVE' | 'CLEAR';
      expectedVersion: number;
      menuItemId?: string;
      cartItemId?: string;
      quantity?: number;
      participantAlias: string;
      modifiers: Array<{ groupName: string; optionName: string; extraPriceCop: number }>;
      notes?: string;
    },
  ) {
    const current = (await this.cache.getJson<SessionCartState>(this.cartKey(sessionId))) ?? {
      version: 0,
      items: [],
    };

    if (input.expectedVersion !== current.version) {
      throw new ConflictException({
        message: 'El carrito de la mesa cambió por otro integrante. Sincronizando...',
        currentCart: await this.getCart(sessionId),
      });
    }

    let nextItems: CartItemEntry[] = [...current.items];

    if (input.action === 'CLEAR') {
      nextItems = [];
    } else if (input.action === 'REMOVE') {
      nextItems = nextItems.filter((it) => it.cartItemId !== input.cartItemId);
    } else if (input.action === 'UPDATE_QTY') {
      const qty = input.quantity ?? 1;
      if (qty <= 0) {
        nextItems = nextItems.filter((it) => it.cartItemId !== input.cartItemId);
      } else {
        nextItems = nextItems.map((it) =>
          it.cartItemId === input.cartItemId ? { ...it, quantity: qty } : it,
        );
      }
    } else if (input.action === 'ADD') {
      if (!input.menuItemId) throw new BadRequestException('menuItemId es requerido.');
      const menuItem = await this.prisma.menuItem.findFirst({
        where: { id: input.menuItemId, restaurantId, branchId, active: true },
      });
      if (!menuItem) throw new NotFoundException('Plato no encontrado.');
      if (!menuItem.isAvailable || (menuItem.stockQuantity !== null && menuItem.stockQuantity <= 0)) {
        throw new BadRequestException(`El plato "${menuItem.name}" se encuentra agotado.`);
      }

      const qty = Math.max(1, input.quantity ?? 1);
      const modifiersTotalCop = input.modifiers.reduce((acc, m) => acc + m.extraPriceCop, 0);
      nextItems.push({
        cartItemId: crypto.randomUUID(),
        menuItemId: menuItem.id,
        itemName: menuItem.name,
        participantAlias: input.participantAlias || 'Invitado',
        quantity: qty,
        unitPriceCop: menuItem.priceCop,
        modifiersTotalCop,
        modifiers: input.modifiers,
        notes: input.notes,
      });
    }

    const updated: SessionCartState = {
      version: current.version + 1,
      items: nextItems,
    };

    await this.cache.setJson(this.cartKey(sessionId), updated, 8 * 3600);
    const subtotalCop = nextItems.reduce(
      (acc, i) => acc + (i.unitPriceCop + i.modifiersTotalCop) * i.quantity,
      0,
    );
    const payload = { ...updated, subtotalCop };
    this.realtime.emitCartUpdated(sessionId, payload);
    return payload;
  }

  async resetCartAfterRound(sessionId: string, nextVersion: number) {
    const empty: SessionCartState = { version: nextVersion, items: [] };
    await this.cache.setJson(this.cartKey(sessionId), empty, 8 * 3600);
    this.realtime.emitCartUpdated(sessionId, { ...empty, subtotalCop: 0 });
  }
}

@Controller('api/cart')
export class CartController {
  constructor(private readonly cartService: CartService) {}

  @Get()
  @UseGuards(GuestAuthGuard)
  getCart(@CurrentGuest() guest: GuestSessionJwtPayload) {
    return this.cartService.getCart(guest.sessionId);
  }

  @Post('mutate')
  @UseGuards(GuestAuthGuard)
  mutateCart(@CurrentGuest() guest: GuestSessionJwtPayload, @Body() body: unknown) {
    const parsed = cartMutationSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.cartService.mutateCart(
      guest.sessionId,
      guest.restaurantId,
      guest.branchId,
      {
        ...parsed.data,
        participantAlias: parsed.data.participantAlias || guest.alias,
      },
    );
  }
}

@Module({
  imports: [SessionsModule],
  controllers: [CartController],
  providers: [CartService],
  exports: [CartService],
})
export class CartModule {}
