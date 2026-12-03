import {
  BadRequestException,
  CanActivate,
  Controller,
  Delete,
  ExecutionContext,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Body,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {
  calculateColombianBillSummary,
  calculateItemPrepEta,
  CONSUMIDOR_FINAL_DOC,
  CONSUMIDOR_FINAL_NAME,
  issueInvoiceSchema,
  moveSessionSchema,
  PUBLIC_TABLE_COLOR_MAP,
  verifyTablePinSchema,
  type TableStatus,
  type TaxType,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CacheStoreService, RealtimeGateway } from '../realtime/realtime.module';
import { AuditService } from '../audit/audit.module';
import {
  CurrentGuest,
  CurrentStaff,
  Roles,
  type GuestSessionJwtPayload,
  type StaffJwtPayload,
} from '../../common/auth.decorators';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import {
  generateFourDigitPin,
  getGuestJwtSecret,
  getReceiptJwtSecret,
  resolveWompiCredentials,
} from '../../common/crypto.util';
import { findActiveHappyHours, getKitchenQueueByStation } from '../../common/restaurant-helpers';
import { RateLimit, RateLimitGuard } from '../../common/rate-limit.guard';

@Injectable()
export class GuestAuthGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheStoreService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const headerToken: string | undefined = req.headers['x-guest-session'];
    const authHeader: string | undefined = req.headers.authorization;
    const token =
      headerToken || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined);

    if (!token) {
      throw new UnauthorizedException('Debes validar el PIN de la mesa para operar.');
    }

    let decoded: GuestSessionJwtPayload;
    try {
      decoded = jwt.verify(token, getGuestJwtSecret()) as GuestSessionJwtPayload;
    } catch {
      throw new UnauthorizedException('Tu sesión en mesa expiró.');
    }

    const cancelledByStaff = await this.cache.get(`cancelled_session:${decoded.sessionId}`);
    if (cancelledByStaff) {
      throw new UnauthorizedException('Esta cuenta fue eliminada o liberada por recepción.');
    }

    const invalidated = await this.cache.get(`revoked_session:${decoded.sessionId}`);
    if (invalidated) {
      throw new UnauthorizedException('La cuenta de esta mesa ya fue cerrada.');
    }

    const session = await this.prisma.tableSession.findUnique({
      where: { id: decoded.sessionId },
    });
    if (!session) {
      throw new UnauthorizedException('La sesión de esta mesa ya no está activa.');
    }
    if (session.status === 'CANCELLED') {
      throw new UnauthorizedException('Esta cuenta fue eliminada o liberada por recepción.');
    }
    if (session.status === 'CLOSED') {
      throw new UnauthorizedException('La cuenta de esta mesa ya fue cerrada.');
    }

    req.guestSession = decoded;
    return true;
  }
}

@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheStoreService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
  ) {}

  async resolveTableQr(codeToken: string) {
    const table = await this.prisma.table.findUnique({
      where: { codeToken },
      include: { restaurant: true, branch: true },
    });
    if (!table || !table.active) {
      throw new NotFoundException('Código QR de mesa inválido.');
    }

    // Si la mesa fue unida (MERGED), redirigir a la mesa maestra
    const effectiveTableId =
      table.status === 'MERGED' && table.mergedIntoTableId ? table.mergedIntoTableId : table.id;
    const effectiveTable =
      effectiveTableId === table.id
        ? table
        : await this.prisma.table.findUnique({
            where: { id: effectiveTableId },
            include: { restaurant: true, branch: true },
          });
    if (!effectiveTable) {
      throw new NotFoundException('Mesa maestra no encontrada.');
    }

    const activeSessions = await this.prisma.tableSession.findMany({
      where: {
        tableId: effectiveTable.id,
        status: { in: ['OPEN', 'PAYMENT_PENDING'] },
      },
      orderBy: { openedAt: 'asc' },
      select: {
        id: true,
        sessionLabel: true,
        status: true,
        requirePinApproval: true,
        pinApproved: true,
        openedAt: true,
      },
    });

    return {
      restaurant: {
        id: effectiveTable.restaurant.id,
        name: effectiveTable.restaurant.name,
        taxRegime: effectiveTable.restaurant.taxRegime,
        defaultTaxIncluded: effectiveTable.restaurant.defaultTaxIncluded,
      },
      branch: {
        id: effectiveTable.branch.id,
        name: effectiveTable.branch.name,
        requireSessionPin: effectiveTable.branch.requireSessionPin,
      },
      table: {
        id: effectiveTable.id,
        originalTableNumber: table.number,
        number: effectiveTable.number,
        zone: effectiveTable.zone,
        capacity: effectiveTable.capacity,
        status: effectiveTable.status,
      },
      activeSessions,
    };
  }

  async openOrJoinGuestSession(input: {
    codeToken: string;
    visitPin?: string;
    alias: string;
    sessionId?: string;
  }) {
    const resolved = await this.resolveTableQr(input.codeToken);
    const tableId = resolved.table.id;

    // Rate limiting básico por mesa para prevenir fuerza bruta de PIN
    const attemptKey = `pin_attempts:${tableId}`;
    const rawAttempts = Number((await this.cache.get(attemptKey)) ?? '0');

    let targetSession = input.sessionId
      ? await this.prisma.tableSession.findFirst({
          where: {
            id: input.sessionId,
            tableId,
            status: { in: ['OPEN', 'PAYMENT_PENDING'] },
          },
        })
      : null;

    if (!targetSession) {
      const openSessions = await this.prisma.tableSession.findMany({
        where: {
          tableId,
          status: { in: ['OPEN', 'PAYMENT_PENDING'] },
        },
        orderBy: { openedAt: 'asc' },
      });
      if (input.visitPin && openSessions.length > 1) {
        targetSession =
          openSessions.find((s) => s.visitPin === input.visitPin) ?? openSessions[0] ?? null;
      } else {
        targetSession = openSessions[0] ?? null;
      }
    }

    if (!targetSession) {
      // Si no hay sesión abierta, crear sesión pendiente de validación por recepción (o auto-abierta si branch no exige PIN)
      const visitPin = generateFourDigitPin();
      const requirePin = resolved.branch.requireSessionPin;

      targetSession = await this.prisma.tableSession.create({
        data: {
          restaurantId: resolved.restaurant.id,
          branchId: resolved.branch.id,
          tableId,
          sessionLabel: 'Principal',
          visitPin,
          requirePinApproval: requirePin,
          pinApproved: !requirePin,
          status: 'OPEN',
        },
      });

      if (resolved.table.status === 'AVAILABLE' || resolved.table.status === 'CLEANING') {
        await this.prisma.table.update({
          where: { id: tableId },
          data: { status: 'OCCUPIED' },
        });
        this.realtime.emitTableStatus(resolved.restaurant.id, resolved.branch.id, {
          tableId,
          status: 'OCCUPIED',
          publicColor: 'RED',
          publicLabel: 'Ocupada',
        });
      }
    }

    if (targetSession.requirePinApproval && rawAttempts >= 12) {
      throw new ForbiddenException('Demasiados intentos fallidos de PIN. Solicita apoyo al mesero.');
    }

    if (targetSession.requirePinApproval && !targetSession.pinApproved) {
      // Si no envió PIN o no coincide, devolver estado pendiente y generar secreto de reclamo para este dispositivo
      if (!input.visitPin || input.visitPin !== targetSession.visitPin) {
        if (input.visitPin) {
          await this.cache.set(attemptKey, String(rawAttempts + 1), 120);
        }
        const claimSecret = crypto.randomBytes(16).toString('hex');
        await this.cache.set(`pending_claim:${targetSession.id}:${claimSecret}`, '1', 1800);
        return {
          validated: false,
          pendingReceptionApproval: true,
          sessionId: targetSession.id,
          claimSecret,
          wrongPinEntered: Boolean(input.visitPin),
          message: input.visitPin
            ? 'El PIN ingresado no coincide. Espera a que Recepción apruebe tu mesa o pide el PIN actual al mesero.'
            : 'Solicitud enviada a Recepción. Espera un segundo a que aprueben la mesa o ingresa el PIN de 4 dígitos.',
        };
      }
    } else if (targetSession.requirePinApproval) {
      if (!input.visitPin) {
        return {
          validated: false,
          pendingReceptionApproval: false,
          requiresPin: true,
          sessionId: targetSession.id,
          message: 'Esta mesa ya tiene una sesión activa. Ingresa el PIN de 4 dígitos entregado al abrirla.',
        };
      }
      if (input.visitPin !== targetSession.visitPin) {
        await this.cache.set(attemptKey, String(rawAttempts + 1), 120);
        throw new UnauthorizedException('PIN de mesa incorrecto. Solicítalo al mesero o en Recepción.');
      }
    }

    await this.cache.del(attemptKey);
    return this.signGuestSessionResponse(
      targetSession.id,
      tableId,
      resolved.restaurant.id,
      resolved.branch.id,
      input.alias,
    );
  }

  async claimApprovedSession(input: { sessionId: string; claimSecret: string; alias: string }) {
    const validClaim = await this.cache.get(
      `pending_claim:${input.sessionId}:${input.claimSecret}`,
    );
    if (!validClaim) {
      throw new UnauthorizedException('Tu solicitud pendiente expiró. Ingresa con el PIN de mesa.');
    }
    const session = await this.prisma.tableSession.findUnique({
      where: { id: input.sessionId },
    });
    if (!session || session.status === 'CLOSED' || !session.pinApproved) {
      return { validated: false, pendingReceptionApproval: true };
    }
    await this.cache.del(`pending_claim:${input.sessionId}:${input.claimSecret}`);
    return this.signGuestSessionResponse(
      session.id,
      session.tableId,
      session.restaurantId,
      session.branchId,
      input.alias,
    );
  }

  private signGuestSessionResponse(
    sessionId: string,
    tableId: string,
    restaurantId: string,
    branchId: string,
    alias: string,
  ) {
    const deviceId = crypto.randomBytes(8).toString('hex');
    const payload: GuestSessionJwtPayload = {
      sessionId,
      tableId,
      restaurantId,
      branchId,
      alias: alias.trim() || 'Invitado',
      deviceId,
    };

    const guestToken = jwt.sign(payload, getGuestJwtSecret(), { expiresIn: '8h' });
    return {
      validated: true,
      pendingReceptionApproval: false,
      guestToken,
      receiptToken: this.signReceiptToken(sessionId),
      sessionId,
      alias: payload.alias,
    };
  }

  signReceiptToken(sessionId: string): string {
    return jwt.sign({ sessionId, scope: 'receipt' }, getReceiptJwtSecret(), { expiresIn: '24h' });
  }

  verifyReceiptToken(token: string, sessionId: string): boolean {
    try {
      const decoded = jwt.verify(token, getReceiptJwtSecret()) as {
        sessionId?: string;
        scope?: string;
      };
      return decoded.scope === 'receipt' && decoded.sessionId === sessionId;
    } catch {
      return false;
    }
  }

  async staffOpenSession(
    restaurantId: string,
    branchId: string,
    tableId: string,
    staffUserId: string,
    label = 'Principal',
    allowSplitSession = false,
    requirePinApproval?: boolean,
  ) {
    const [table, branch] = await Promise.all([
      this.prisma.table.findFirst({
        where: { id: tableId, restaurantId, branchId, active: true },
      }),
      this.prisma.branch.findUnique({ where: { id: branchId } }),
    ]);
    if (!table) throw new NotFoundException('Mesa no encontrada.');

    if (!allowSplitSession) {
      const existing = await this.prisma.tableSession.findFirst({
        where: { tableId, status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
      });
      if (existing) {
        return existing;
      }
    }

    const usePin = requirePinApproval ?? branch?.requireSessionPin ?? true;
    const visitPin = generateFourDigitPin();
    const session = await this.prisma.tableSession.create({
      data: {
        restaurantId,
        branchId,
        tableId,
        sessionLabel: label,
        visitPin,
        requirePinApproval: usePin,
        pinApproved: true,
        status: 'OPEN',
        openedByUserId: staffUserId,
      },
    });

    if (table.status !== 'OCCUPIED') {
      await this.prisma.table.update({
        where: { id: tableId },
        data: { status: 'OCCUPIED' },
      });
      this.realtime.emitTableStatus(restaurantId, branchId, {
        tableId,
        status: 'OCCUPIED',
        publicColor: 'RED',
        publicLabel: 'Ocupada',
      });
    }

    return session;
  }

  async approvePendingSession(
    restaurantId: string,
    branchId: string,
    sessionId: string,
    actorUserId: string,
  ) {
    const session = await this.prisma.tableSession.findFirst({
      where: { id: sessionId, restaurantId, branchId },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada.');

    const updated = await this.prisma.tableSession.update({
      where: { id: session.id },
      data: { pinApproved: true, openedByUserId: actorUserId },
    });
    await this.cache.del(`pin_attempts:${session.tableId}`);
    this.realtime.emitPaymentUpdated(restaurantId, branchId, session.id, {
      sessionId: session.id,
      pinApproved: true,
    });
    this.realtime.emitTableStatus(restaurantId, branchId, {
      tableId: session.tableId,
      status: 'OCCUPIED',
      publicColor: 'RED',
      publicLabel: 'Ocupada',
    });
    return updated;
  }

  async cancelEmptySession(
    restaurantId: string,
    branchId: string,
    sessionId: string,
    actorUserId?: string,
    actorRole?: string,
  ) {
    const session = await this.prisma.tableSession.findFirst({
      where: { id: sessionId, restaurantId, branchId },
      include: { items: true, payments: true },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada.');
    if (session.status === 'CLOSED' || session.status === 'CANCELLED') {
      throw new BadRequestException('Esta cuenta ya fue cerrada o eliminada.');
    }

    const hasActiveItems = session.items.some((it) => it.status !== 'CANCELLED');
    const hasApprovedPayments = session.payments.some((p) => p.status === 'APPROVED');
    if (hasActiveItems || hasApprovedPayments) {
      throw new BadRequestException(
        'La cuenta tiene pedidos activos o pagos aprobados. Anula los ítems o cobra la cuenta antes de cerrarla.',
      );
    }

    await this.prisma.$transaction([
      this.prisma.paymentTransaction.updateMany({
        where: { tableSessionId: session.id, status: { in: ['INITIATED', 'VERIFYING'] } },
        data: { status: 'EXPIRED' },
      }),
      this.prisma.tableSession.update({
        where: { id: session.id },
        data: { status: 'CANCELLED', closedAt: new Date() },
      }),
    ]);

    await this.cache.del(`cart:${session.id}`);
    await this.cache.set(`cancelled_session:${session.id}`, '1', 3600 * 12);
    await this.cache.set(`revoked_session:${session.id}`, '1', 3600 * 12);

    if (actorUserId && actorRole) {
      await this.audit.record({
        restaurantId,
        branchId,
        actorUserId,
        actorRole,
        action: 'SESSION_CANCELLED_EMPTY',
        entityType: 'TableSession',
        entityId: session.id,
        metadata: { tableId: session.tableId, sessionLabel: session.sessionLabel },
      });
    }

    this.realtime.emitPaymentUpdated(restaurantId, branchId, session.id, {
      sessionId: session.id,
      cancelled: true,
    });

    const remainingOpen = await this.prisma.tableSession.count({
      where: {
        tableId: session.tableId,
        status: { in: ['OPEN', 'PAYMENT_PENDING'] },
      },
    });
    if (remainingOpen === 0) {
      await this.prisma.$transaction([
        this.prisma.table.update({
          where: { id: session.tableId },
          data: { status: 'AVAILABLE' },
        }),
        this.prisma.table.updateMany({
          where: { mergedIntoTableId: session.tableId, status: 'MERGED' },
          data: { status: 'AVAILABLE', mergedIntoTableId: null },
        }),
      ]);
      this.realtime.emitTableStatus(restaurantId, branchId, {
        tableId: session.tableId,
        status: 'AVAILABLE',
        publicColor: 'GREEN',
        publicLabel: 'Libre',
      });
    } else {
      const stillPendingPay = await this.prisma.tableSession.count({
        where: { tableId: session.tableId, status: 'PAYMENT_PENDING' },
      });
      const nextStatus: TableStatus = stillPendingPay > 0 ? 'PAYMENT_PENDING' : 'OCCUPIED';
      await this.prisma.table.update({
        where: { id: session.tableId },
        data: { status: nextStatus },
      });
      this.realtime.emitTableStatus(restaurantId, branchId, {
        tableId: session.tableId,
        status: nextStatus,
        publicColor: 'RED',
        publicLabel: 'Ocupada',
      });
    }
    return { ok: true, tableFreed: remainingOpen === 0 };
  }

  async resetPinAndUnblock(
    restaurantId: string,
    branchId: string,
    sessionId: string,
    regenerate = false,
  ) {
    const session = await this.prisma.tableSession.findFirst({
      where: { id: sessionId, restaurantId, branchId },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada.');
    await this.cache.del(`pin_attempts:${session.tableId}`);
    if (regenerate) {
      const nextPin = generateFourDigitPin();
      return this.prisma.tableSession.update({
        where: { id: session.id },
        data: { visitPin: nextPin },
      });
    }
    return session;
  }

  async moveSessionToTable(
    restaurantId: string,
    branchId: string,
    sessionId: string,
    targetTableId: string,
    keepOldTableDirty: boolean,
    actorUserId: string,
    actorRole: string,
  ) {
    const [session, targetTable] = await Promise.all([
      this.prisma.tableSession.findFirst({
        where: { id: sessionId, restaurantId, branchId, status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
      }),
      this.prisma.table.findFirst({
        where: { id: targetTableId, restaurantId, branchId, active: true },
      }),
    ]);

    if (!session) throw new NotFoundException('Sesión activa no encontrada.');
    if (!targetTable) throw new NotFoundException('Mesa destino no encontrada.');
    if (targetTable.status !== 'AVAILABLE') {
      throw new BadRequestException('La mesa destino debe estar libre.');
    }

    const oldTableId = session.tableId;
    const oldNextStatus: TableStatus = keepOldTableDirty ? 'CLEANING' : 'AVAILABLE';

    await this.prisma.$transaction([
      this.prisma.tableSession.update({
        where: { id: session.id },
        data: { tableId: targetTable.id },
      }),
      this.prisma.table.update({
        where: { id: oldTableId },
        data: { status: oldNextStatus },
      }),
      this.prisma.table.update({
        where: { id: targetTable.id },
        data: { status: session.status === 'PAYMENT_PENDING' ? 'PAYMENT_PENDING' : 'OCCUPIED' },
      }),
    ]);

    await this.audit.record({
      restaurantId,
      branchId,
      actorUserId,
      actorRole,
      action: 'SESSION_MOVED',
      entityType: 'TableSession',
      entityId: session.id,
      metadata: { oldTableId, targetTableId },
    });

    const oldPub = PUBLIC_TABLE_COLOR_MAP[oldNextStatus];
    this.realtime.emitTableStatus(restaurantId, branchId, {
      tableId: oldTableId,
      status: oldNextStatus,
      publicColor: oldPub.color,
      publicLabel: oldPub.label,
    });
    this.realtime.emitTableStatus(restaurantId, branchId, {
      tableId: targetTable.id,
      status: session.status === 'PAYMENT_PENDING' ? 'PAYMENT_PENDING' : 'OCCUPIED',
      publicColor: 'RED',
      publicLabel: 'Ocupada',
    });

    return { ok: true, sessionId: session.id, oldTableId, newTableId: targetTable.id };
  }

  /**
   * Recalcula autoritativamente subtotal, descuentos, impuestos, abonos y saldo pendiente en PostgreSQL.
   */
  async recalculateSessionTotals(sessionId: string) {
    const session = await this.prisma.tableSession.findUnique({
      where: { id: sessionId },
      include: {
        items: true,
        payments: { where: { status: 'APPROVED' } },
      },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada.');

    const activeItems = session.items.filter((it) => it.status !== 'CANCELLED');

    let discountRule: {
      id: string;
      code: string | null;
      type: 'PERCENT' | 'FIXED_AMOUNT';
      value: number;
      maxDiscountCop: number | null;
    } | null = null;

    if (session.discountId) {
      const found = await this.prisma.discountRule.findFirst({
        where: { id: session.discountId, active: true },
      });
      if (found && (!found.expiresAt || found.expiresAt >= new Date())) {
        discountRule = {
          id: found.id,
          code: found.code,
          type: found.type as 'PERCENT' | 'FIXED_AMOUNT',
          value: found.value,
          maxDiscountCop: found.maxDiscountCop,
        };
      }
    } else {
      // Buscar Happy Hour automático vigente si no hay cupón explícito
      const activeHhs = await findActiveHappyHours(
        this.prisma,
        session.restaurantId,
        session.branchId,
      );
      const hh = activeHhs[0];
      if (hh) {
        discountRule = {
          id: hh.id,
          code: hh.code,
          type: hh.type as 'PERCENT' | 'FIXED_AMOUNT',
          value: hh.value,
          maxDiscountCop: hh.maxDiscountCop,
        };
      }
    }

    const bill = calculateColombianBillSummary(
      activeItems.map((it) => ({
        unitPriceCop: it.unitPriceCop,
        modifiersTotalCop: it.modifiersTotalCop,
        quantity: it.quantity,
        taxType: it.taxType as TaxType,
        taxIncluded: it.taxIncluded,
        isComplimentary: it.isComplimentary,
      })),
      { discount: discountRule },
    );

    const paidCop = session.payments.reduce((acc, p) => acc + p.amountCop, 0);
    const tipCop = session.payments.reduce((acc, p) => acc + p.tipCop, 0);
    const totalCop = bill.totalConsumptionCop;
    const balanceCop = Math.max(0, totalCop - paidCop);

    return this.prisma.tableSession.update({
      where: { id: session.id },
      data: {
        subtotalBaseCop: bill.subtotalBaseCop,
        discountCop: bill.discountCop,
        impoconsumoCop: bill.impoconsumoCop,
        vatCop: bill.vatCop,
        tipCop,
        totalCop,
        paidCop,
        balanceCop,
      },
    });
  }

  async expireStaleVerifyingPayments(sessionId: string) {
    const now = new Date();
    const expiredResult = await this.prisma.paymentTransaction.updateMany({
      where: {
        tableSessionId: sessionId,
        status: 'VERIFYING',
        expiresAt: { lt: now },
      },
      data: { status: 'EXPIRED' },
    });
    if (expiredResult.count === 0) return;

    const activePending = await this.prisma.paymentTransaction.count({
      where: {
        tableSessionId: sessionId,
        status: { in: ['VERIFYING', 'INITIATED'] },
      },
    });
    if (activePending > 0) return;

    const session = await this.prisma.tableSession.findUnique({ where: { id: sessionId } });
    if (!session || session.status !== 'PAYMENT_PENDING') return;

    await this.prisma.$transaction([
      this.prisma.tableSession.update({
        where: { id: session.id },
        data: { status: 'OPEN' },
      }),
      this.prisma.table.update({
        where: { id: session.tableId },
        data: { status: 'OCCUPIED' },
      }),
    ]);

    this.realtime.emitTableStatus(session.restaurantId, session.branchId, {
      tableId: session.tableId,
      status: 'OCCUPIED',
      publicColor: 'RED',
      publicLabel: 'Ocupada',
    });
  }

  async getSessionSummary(
    sessionId: string,
    tenantFilter?: { restaurantId: string; branchId: string },
  ) {
    if (tenantFilter) {
      const owned = await this.prisma.tableSession.findFirst({
        where: {
          id: sessionId,
          restaurantId: tenantFilter.restaurantId,
          branchId: tenantFilter.branchId,
        },
        select: { id: true },
      });
      if (!owned) throw new NotFoundException('Sesión no encontrada.');
    }
    await this.expireStaleVerifyingPayments(sessionId);
    await this.recalculateSessionTotals(sessionId);
    const session = await this.prisma.tableSession.findUnique({
      where: { id: sessionId },
      include: {
        table: true,
        restaurant: {
          select: {
            wompiEnv: true,
            wompiPublicKey: true,
            wompiPrivateKey: true,
            wompiIntegritySecret: true,
            wompiEventsSecret: true,
          },
        },
        rounds: { orderBy: { roundNumber: 'asc' } },
        items: { orderBy: { createdAt: 'asc' } },
        payments: { orderBy: { createdAt: 'desc' } },
        invoices: {
          where: { docType: { in: ['ELECTRONIC_POS', 'FEV'] } },
          orderBy: { createdAt: 'desc' },
        },
      },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada.');

    const [menuItems, queueByStation] = await Promise.all([
      this.prisma.menuItem.findMany({
        where: { restaurantId: session.restaurantId, branchId: session.branchId, active: true },
        select: { id: true, prepTimeBaseMin: true },
      }),
      getKitchenQueueByStation(this.prisma, session.restaurantId, session.branchId),
    ]);

    const prepMap = new Map(menuItems.map((m) => [m.id, m.prepTimeBaseMin]));

    const enrichedItems = session.items.map((it) => {
      const prepTimeTargetMin = prepMap.get(it.menuItemId) ?? 15;
      const eta = calculateItemPrepEta(prepTimeTargetMin, queueByStation[it.station] ?? 0);
      return {
        ...it,
        prepTimeTargetMin,
        ...eta,
      };
    });

    const enrichedRounds = session.rounds.map((r) => {
      const roundItems = enrichedItems.filter((it) => it.orderRoundId === r.id);
      const nonCancelled = roundItems.filter((it) => it.status !== 'CANCELLED');
      const activeCount = nonCancelled.filter(
        (it) => it.status === 'RECEIVED' || it.status === 'PREPARING',
      ).length;
      const readyCount = nonCancelled.filter((it) => it.status === 'READY').length;
      const deliveredCount = nonCancelled.filter((it) => it.status === 'DELIVERED').length;

      const estimatedMinMinutes =
        nonCancelled.length > 0
          ? Math.max(...nonCancelled.map((it) => it.estimatedMinMinutes))
          : 12;
      const estimatedMaxMinutes =
        nonCancelled.length > 0
          ? Math.max(...nonCancelled.map((it) => it.estimatedMaxMinutes))
          : 18;

      let status: 'RECEIVED' | 'PREPARING' | 'READY' | 'DELIVERED' | 'CANCELLED' = 'RECEIVED';
      if (nonCancelled.length === 0) {
        status = 'CANCELLED';
      } else if (deliveredCount === nonCancelled.length) {
        status = 'DELIVERED';
      } else if (readyCount + deliveredCount === nonCancelled.length) {
        status = 'READY';
      } else if (nonCancelled.some((it) => it.status === 'PREPARING' || it.status === 'READY')) {
        status = 'PREPARING';
      }

      const timestamps = nonCancelled
        .map((it) => (it.deliveredAt ?? it.readyAt)?.getTime() ?? 0)
        .filter((ms) => ms > 0);
      const completedAt =
        (status === 'READY' || status === 'DELIVERED') && timestamps.length > 0
          ? new Date(Math.max(...timestamps)).toISOString()
          : null;

      return {
        ...r,
        status,
        itemsCount: nonCancelled.length,
        activeCount,
        readyCount,
        deliveredCount,
        estimatedMinMinutes,
        estimatedMaxMinutes,
        estimatedRangeLabel: `${estimatedMinMinutes} - ${estimatedMaxMinutes} min`,
        estimatedReadyAt: new Date(
          r.createdAt.getTime() + estimatedMaxMinutes * 60_000,
        ).toISOString(),
        completedAt,
      };
    });

    const verifyingReservedCop = session.payments
      .filter((p) => p.status === 'VERIFYING')
      .reduce((acc, p) => acc + p.amountCop, 0);

    const wompiCfg = resolveWompiCredentials(session.restaurant);
    const { restaurant: _rest, ...sessionData } = session;

    return {
      ...sessionData,
      rounds: enrichedRounds,
      items: enrichedItems,
      serverNowIso: new Date().toISOString(),
      verifyingReservedCop,
      availableToPayCop: Math.max(0, session.balanceCop - verifyingReservedCop),
      wompiConfigured: wompiCfg.isRealConfigured,
      wompiEnv: wompiCfg.env,
      receiptToken: this.signReceiptToken(session.id),
    };
  }

  async applyCoupon(sessionId: string, couponCode: string) {
    return this.cache.withLock(`coupon:${sessionId}`, 5000, async () => {
      const session = await this.prisma.tableSession.findUnique({ where: { id: sessionId } });
      if (!session || session.status === 'CLOSED' || session.status === 'CANCELLED') {
        throw new NotFoundException('Sesión activa no encontrada.');
      }
      const cleanCode = couponCode.trim().toUpperCase();
      const rule = await this.prisma.discountRule.findFirst({
        where: {
          restaurantId: session.restaurantId,
          branchId: session.branchId,
          code: cleanCode,
          active: true,
        },
      });
      if (!rule) {
        throw new BadRequestException('Cupón inválido o expirado.');
      }
      if (rule.expiresAt && rule.expiresAt < new Date()) {
        throw new BadRequestException('El cupón ya venció.');
      }

      if (session.discountId !== rule.id) {
        await this.prisma.$transaction(async (tx) => {
          const incremented = await tx.discountRule.updateMany({
            where: {
              id: rule.id,
              active: true,
              ...(rule.maxUses !== null ? { usedCount: { lt: rule.maxUses } } : {}),
            },
            data: { usedCount: { increment: 1 } },
          });
          if (incremented.count === 0) {
            throw new BadRequestException('El cupón alcanzó su límite de usos.');
          }
          if (session.discountId) {
            await tx.discountRule.updateMany({
              where: { id: session.discountId, usedCount: { gt: 0 } },
              data: { usedCount: { decrement: 1 } },
            });
          }
          await tx.tableSession.update({
            where: { id: session.id },
            data: { discountId: rule.id, discountCode: cleanCode },
          });
        });
      }

      return this.getSessionSummary(session.id);
    });
  }

  async removeCoupon(sessionId: string) {
    return this.cache.withLock(`coupon:${sessionId}`, 5000, async () => {
      const session = await this.prisma.tableSession.findUnique({ where: { id: sessionId } });
      if (!session || session.status === 'CLOSED' || session.status === 'CANCELLED') {
        throw new NotFoundException('Sesión activa no encontrada.');
      }
      if (session.discountId) {
        await this.prisma.$transaction(async (tx) => {
          await tx.discountRule.updateMany({
            where: { id: session.discountId!, usedCount: { gt: 0 } },
            data: { usedCount: { decrement: 1 } },
          });
          await tx.tableSession.update({
            where: { id: session.id },
            data: { discountId: null, discountCode: null },
          });
        });
      }
      return this.getSessionSummary(session.id);
    });
  }

  async setBillingPreferences(
    sessionId: string,
    input: {
      docType: 'ELECTRONIC_POS' | 'FEV' | 'CREDIT_NOTE';
      customerDocType: string;
      customerDocNumber: string;
      customerName: string;
      customerEmail?: string;
    },
  ) {
    const session = await this.prisma.tableSession.findUnique({ where: { id: sessionId } });
    if (!session || session.status === 'CLOSED' || session.status === 'CANCELLED') {
      throw new NotFoundException('Sesión activa no encontrada.');
    }

    await this.prisma.tableSession.update({
      where: { id: session.id },
      data: {
        desiredDocType: input.docType === 'FEV' ? 'FEV' : 'ELECTRONIC_POS',
        desiredCustomerDocType: input.customerDocType || 'CONSUMIDOR_FINAL',
        desiredCustomerDocNumber: input.customerDocNumber?.trim() || CONSUMIDOR_FINAL_DOC,
        desiredCustomerName: input.customerName?.trim() || CONSUMIDOR_FINAL_NAME,
        desiredCustomerEmail: input.customerEmail?.trim() || null,
      },
    });

    return this.getSessionSummary(session.id);
  }
}

@Controller('api/sessions')
export class SessionsController {
  constructor(private readonly sessionsService: SessionsService) {}

  @Get('resolve-qr/:codeToken')
  resolveQr(@Param('codeToken') codeToken: string) {
    return this.sessionsService.resolveTableQr(codeToken);
  }

  @Post('guest-enter')
  @UseGuards(RateLimitGuard)
  @RateLimit('guest_enter', 25, 60)
  guestEnter(@Body() body: unknown) {
    const parsed = verifyTablePinSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.sessionsService.openOrJoinGuestSession(parsed.data);
  }

  @Post('guest-claim-approved')
  guestClaimApproved(
    @Body() body: { sessionId?: string; claimSecret?: string; alias?: string },
  ) {
    if (!body?.sessionId || !body?.claimSecret) {
      throw new BadRequestException('sessionId y claimSecret requeridos.');
    }
    return this.sessionsService.claimApprovedSession({
      sessionId: body.sessionId,
      claimSecret: body.claimSecret,
      alias: body.alias || 'Invitado',
    });
  }

  @Get('guest/me')
  @UseGuards(GuestAuthGuard)
  getMyGuestSession(@CurrentGuest() guest: GuestSessionJwtPayload) {
    return this.sessionsService.getSessionSummary(guest.sessionId);
  }

  @Post('guest/apply-coupon')
  @UseGuards(GuestAuthGuard)
  applyGuestCoupon(
    @CurrentGuest() guest: GuestSessionJwtPayload,
    @Body() body: { code?: string },
  ) {
    if (!body?.code) throw new BadRequestException('Código de cupón requerido.');
    return this.sessionsService.applyCoupon(guest.sessionId, body.code);
  }

  @Delete('guest/coupon')
  @UseGuards(GuestAuthGuard)
  removeGuestCoupon(@CurrentGuest() guest: GuestSessionJwtPayload) {
    return this.sessionsService.removeCoupon(guest.sessionId);
  }

  @Post('guest/billing-preferences')
  @UseGuards(GuestAuthGuard)
  setGuestBillingPreferences(
    @CurrentGuest() guest: GuestSessionJwtPayload,
    @Body() body: unknown,
  ) {
    const parsed = issueInvoiceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.sessionsService.setBillingPreferences(guest.sessionId, parsed.data);
  }

  @Post('staff/open/:tableId')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  openByStaff(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('tableId') tableId: string,
    @Body() body: { label?: string; allowSplitSession?: boolean; requirePinApproval?: boolean },
  ) {
    return this.sessionsService.staffOpenSession(
      user.restaurantId,
      user.branchId,
      tableId,
      user.sub,
      body?.label ?? 'Principal',
      Boolean(body?.allowSplitSession),
      body?.requirePinApproval,
    );
  }

  @Post('staff/:sessionId/reject-pending')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  rejectPending(@CurrentStaff() user: StaffJwtPayload, @Param('sessionId') sessionId: string) {
    return this.sessionsService.cancelEmptySession(
      user.restaurantId,
      user.branchId,
      sessionId,
      user.sub,
      user.role,
    );
  }

  @Delete('staff/:sessionId')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  deleteEmptySession(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.sessionsService.cancelEmptySession(
      user.restaurantId,
      user.branchId,
      sessionId,
      user.sub,
      user.role,
    );
  }

  @Post('staff/:sessionId/approve')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  approveSession(@CurrentStaff() user: StaffJwtPayload, @Param('sessionId') sessionId: string) {
    return this.sessionsService.approvePendingSession(
      user.restaurantId,
      user.branchId,
      sessionId,
      user.sub,
    );
  }

  @Post('staff/:sessionId/reset-pin')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  resetPin(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() body: { regenerate?: boolean },
  ) {
    return this.sessionsService.resetPinAndUnblock(
      user.restaurantId,
      user.branchId,
      sessionId,
      Boolean(body?.regenerate),
    );
  }

  @Post('staff/:sessionId/move')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  moveSession(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    const parsed = moveSessionSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.sessionsService.moveSessionToTable(
      user.restaurantId,
      user.branchId,
      sessionId,
      parsed.data.targetTableId,
      parsed.data.keepOldTableDirty,
      user.sub,
      user.role,
    );
  }

  @Get('staff/:sessionId')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION', 'WAITER')
  getStaffSession(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('sessionId') sessionId: string,
  ) {
    return this.sessionsService.getSessionSummary(sessionId, {
      restaurantId: user.restaurantId,
      branchId: user.branchId,
    });
  }
}

@Module({
  imports: [AuthModule],
  controllers: [SessionsController],
  providers: [SessionsService, GuestAuthGuard],
  exports: [SessionsService, GuestAuthGuard],
})
export class SessionsModule {}
