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
    return this.cache.withLock(`cart:${sessionId}`, 5000, async () => {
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
        const target = nextItems.find((it) => it.cartItemId === input.cartItemId);
        if (!target) {
          throw new NotFoundException('Ítem no encontrado en el carrito.');
        }
        const qty = input.quantity ?? 1;
        if (qty <= 0) {
          nextItems = nextItems.filter((it) => it.cartItemId !== input.cartItemId);
        } else {
          if (qty > target.quantity) {
            const menuItem = await this.prisma.menuItem.findFirst({
              where: { id: target.menuItemId, restaurantId, branchId, active: true },
            });
            if (!menuItem || !menuItem.isAvailable) {
              throw new BadRequestException(`El plato "${target.itemName}" ya no está disponible.`);
            }
            if (menuItem.stockQuantity !== null) {
              const otherQty = nextItems
                .filter((it) => it.menuItemId === target.menuItemId && it.cartItemId !== target.cartItemId)
                .reduce((acc, it) => acc + it.quantity, 0);
              if (otherQty + qty > menuItem.stockQuantity) {
                throw new BadRequestException(
                  `Stock insuficiente para "${menuItem.name}". Disponibles: ${Math.max(0, menuItem.stockQuantity - otherQty)}.`,
                );
              }
            }
          }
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
        const qty = Math.max(1, input.quantity ?? 1);
        if (!menuItem.isAvailable || (menuItem.stockQuantity !== null && menuItem.stockQuantity <= 0)) {
          throw new BadRequestException(`El plato "${menuItem.name}" se encuentra agotado.`);
        }
        if (menuItem.stockQuantity !== null) {
          const alreadyInCart = nextItems
            .filter((it) => it.menuItemId === menuItem.id)
            .reduce((acc, it) => acc + it.quantity, 0);
          if (alreadyInCart + qty > menuItem.stockQuantity) {
            throw new BadRequestException(
              `Stock insuficiente para "${menuItem.name}". Disponibles: ${Math.max(0, menuItem.stockQuantity - alreadyInCart)}.`,
            );
          }
        }

        // Validación autoritativa de modificadores contra el catálogo en BD (nunca confiar en precios enviados por el cliente)
        const catalogGroups = JSON.parse(menuItem.modifiersJson || '[]') as Array<{
          name: string;
          required?: boolean;
          options: Array<{ name: string; extraPriceCop: number }>;
        }>;
        const verifiedModifiers: Array<{
          groupName: string;
          optionName: string;
          extraPriceCop: number;
        }> = [];
        for (const reqGroup of catalogGroups.filter((g) => g.required)) {
          const matched = input.modifiers.find((m) => m.groupName === reqGroup.name);
          if (!matched) {
            throw new BadRequestException(`Debes seleccionar una opción para "${reqGroup.name}".`);
          }
        }
        for (const chosen of input.modifiers) {
          const group = catalogGroups.find((g) => g.name === chosen.groupName);
          if (!group) {
            throw new BadRequestException(`Grupo de modificador inválido: "${chosen.groupName}".`);
          }
          const opt = group.options.find((o) => o.name === chosen.optionName);
          if (!opt) {
            throw new BadRequestException(
              `Opción de modificador inválida: "${chosen.optionName}" en "${chosen.groupName}".`,
            );
          }
          verifiedModifiers.push({
            groupName: group.name,
            optionName: opt.name,
            extraPriceCop: Math.max(0, Math.round(opt.extraPriceCop || 0)),
          });
        }

        const modifiersTotalCop = verifiedModifiers.reduce((acc, m) => acc + m.extraPriceCop, 0);
        const normalizedAlias = (input.participantAlias || 'Invitado').trim() || 'Invitado';
        const normalizedNotes = input.notes?.trim() || undefined;
        const modsSignature = JSON.stringify(verifiedModifiers);

        const existingIdx = nextItems.findIndex(
          (it) =>
            it.menuItemId === menuItem.id &&
            it.participantAlias === normalizedAlias &&
            (it.notes?.trim() || undefined) === normalizedNotes &&
            JSON.stringify(it.modifiers) === modsSignature,
        );

        if (existingIdx >= 0) {
          const mergedQty = nextItems[existingIdx].quantity + qty;
          if (mergedQty > 500) {
            throw new BadRequestException('La cantidad máxima por línea es 500 unidades.');
          }
          nextItems = nextItems.map((it, idx) =>
            idx === existingIdx ? { ...it, quantity: mergedQty } : it,
          );
        } else {
          nextItems.push({
            cartItemId: crypto.randomUUID(),
            menuItemId: menuItem.id,
            itemName: menuItem.name,
            participantAlias: normalizedAlias,
            quantity: qty,
            unitPriceCop: menuItem.priceCop,
            modifiersTotalCop,
            modifiers: verifiedModifiers,
            notes: normalizedNotes,
          });
        }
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
    });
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
