import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import crypto from 'node:crypto';
import {
  calculateCashChangeCop,
  calculateColombianBillSummary,
  calculateVoluntaryTipCop,
  CONSUMIDOR_FINAL_DOC,
  CONSUMIDOR_FINAL_NAME,
  initiatePaymentSchema,
  roundCashCop,
  splitAmountEquallyCop,
  toWompiCents,
  updateWompiConfigSchema,
  verifyWompiPaymentSchema,
  type PaymentMethod,
  type SplitMode,
  type TaxType,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CacheStoreService, RealtimeGateway } from '../realtime/realtime.module';
import { AuditService } from '../audit/audit.module';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import { GuestAuthGuard, SessionsModule, SessionsService } from '../sessions/sessions.module';
import { BillingModule, BillingService } from '../billing/billing.module';
import {
  CurrentGuest,
  CurrentStaff,
  Roles,
  type GuestSessionJwtPayload,
  type StaffJwtPayload,
} from '../../common/auth.decorators';
import {
  decryptSecret,
  encryptSecret,
  resolveWompiCredentials,
} from '../../common/crypto.util';

export interface ResolvedWompiConfig {
  env: 'sandbox' | 'production';
  publicKey: string;
  privateKey: string;
  integritySecret: string;
  eventsSecret: string;
  isRealConfigured: boolean;
  apiBaseUrl: string;
}

function maskSecret(val: string): string {
  if (!val) return '';
  if (val.length <= 10) return '••••••';
  return `${val.slice(0, 8)}••••${val.slice(-4)}`;
}

function getNestedProperty(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object' && key in acc) {
      return (acc as Record<string, unknown>)[key];
    }
    return '';
  }, obj);
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheStoreService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
    private readonly sessionsService: SessionsService,
    private readonly billingService: BillingService,
  ) {}

  private isDigitalMethod(method: PaymentMethod): boolean {
    return method.startsWith('WOMPI_');
  }

  async resolveWompiConfig(restaurantId: string): Promise<ResolvedWompiConfig> {
    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        wompiEnv: true,
        wompiPublicKey: true,
        wompiPrivateKey: true,
        wompiIntegritySecret: true,
        wompiEventsSecret: true,
      },
    });

    return resolveWompiCredentials(restaurant);
  }

  private computeWompiIntegritySignature(
    reference: string,
    amountInCents: number,
    integritySecret: string,
  ): string {
    return crypto
      .createHash('sha256')
      .update(`${reference}${amountInCents}COP${integritySecret}`)
      .digest('hex');
  }

  private computeLegacyWebhookChecksum(
    txId: string,
    status: string,
    amountInCents: number,
    timestamp: number,
    eventsSecret: string,
  ): string {
    return crypto
      .createHash('sha256')
      .update(`${txId}${status}${amountInCents}${timestamp}${eventsSecret}`)
      .digest('hex');
  }

  private computeDynamicWompiWebhookChecksum(
    data: Record<string, unknown>,
    properties: string[],
    timestamp: number | string,
    eventsSecret: string,
  ): string {
    let raw = '';
    for (const prop of properties) {
      const value = getNestedProperty(data, prop);
      raw += String(value ?? '');
    }
    raw += String(timestamp);
    raw += eventsSecret;
    return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
  }

  private async testWompiConnectivity(cfg: ResolvedWompiConfig) {
    if (!cfg.isRealConfigured) {
      return {
        connected: false,
        merchantName: null as string | null,
        acceptedPaymentMethods: [] as string[],
        privateKeyValid: false,
        message: 'Aún no hay llaves reales de Wompi configuradas (usando credenciales demo).',
      };
    }

    try {
      const merchantRes = await fetch(
        `${cfg.apiBaseUrl}/merchants/${encodeURIComponent(cfg.publicKey)}`,
        { signal: AbortSignal.timeout(8000) },
      );
      if (!merchantRes.ok) {
        return {
          connected: false,
          merchantName: null,
          acceptedPaymentMethods: [] as string[],
          privateKeyValid: false,
          message: `Wompi rechazó la Llave Pública (${merchantRes.status}). Verifica si corresponde a ${cfg.env}.`,
        };
      }

      const merchantJson = (await merchantRes.json()) as {
        data?: {
          name?: string;
          legal_name?: string;
          accepted_payment_methods?: string[];
        };
      };

      let privateKeyValid = false;
      if (cfg.privateKey) {
        const txCheck = await fetch(
          `${cfg.apiBaseUrl}/transactions?reference=${encodeURIComponent(`PING_${Date.now()}`)}`,
          {
            headers: { Authorization: `Bearer ${cfg.privateKey}` },
            signal: AbortSignal.timeout(8000),
          },
        );
        privateKeyValid = txCheck.ok;
      }

      return {
        connected: true,
        merchantName: merchantJson.data?.name || merchantJson.data?.legal_name || 'Comercio Wompi',
        acceptedPaymentMethods: merchantJson.data?.accepted_payment_methods ?? [],
        privateKeyValid,
        message: privateKeyValid
          ? `Conectado con Wompi (${cfg.env.toUpperCase()}): comercio y llave privada verificados.`
          : `Conectado con Wompi (${cfg.env.toUpperCase()}). ${
              cfg.privateKey
                ? 'La Llave Privada devolvió error de autorización.'
                : 'Agrega también la Llave Privada (prv_...) para validar retornos sin webhook HTTPS.'
            }`,
      };
    } catch (err) {
      return {
        connected: false,
        merchantName: null,
        acceptedPaymentMethods: [] as string[],
        privateKeyValid: false,
        message: `No se pudo contactar a Wompi (${err instanceof Error ? err.message : 'red'}).`,
      };
    }
  }

  async getWompiConfigForStaff(restaurantId: string) {
    const cfg = await this.resolveWompiConfig(restaurantId);
    return {
      env: cfg.env,
      publicKey: cfg.isRealConfigured ? cfg.publicKey : '',
      hasPrivateKey: Boolean(cfg.privateKey),
      privateKeyPreview: maskSecret(cfg.privateKey),
      hasIntegritySecret: cfg.isRealConfigured && Boolean(cfg.integritySecret),
      integritySecretPreview: cfg.isRealConfigured ? maskSecret(cfg.integritySecret) : '',
      hasEventsSecret: Boolean(cfg.eventsSecret && cfg.eventsSecret !== 'test_events_hmac_secret'),
      eventsSecretPreview:
        cfg.eventsSecret && cfg.eventsSecret !== 'test_events_hmac_secret'
          ? maskSecret(cfg.eventsSecret)
          : '',
      isRealConfigured: cfg.isRealConfigured,
      apiBaseUrl: cfg.apiBaseUrl,
      webhookPath: '/api/payments/webhooks/wompi',
    };
  }

  async updateWompiConfigByStaff(
    staff: StaffJwtPayload,
    input: {
      env: 'sandbox' | 'production';
      publicKey: string;
      privateKey?: string;
      integritySecret?: string;
      eventsSecret?: string;
    },
  ) {
    if (input.env === 'production') {
      if (!input.publicKey.startsWith('pub_prod_')) {
        throw new BadRequestException(
          'En Producción la Llave Pública de Wompi debe comenzar por "pub_prod_".',
        );
      }
      if (input.privateKey && !input.privateKey.startsWith('prv_prod_')) {
        throw new BadRequestException(
          'En Producción la Llave Privada de Wompi debe comenzar por "prv_prod_".',
        );
      }
    } else {
      if (!input.publicKey.startsWith('pub_test_')) {
        throw new BadRequestException(
          'En Sandbox la Llave Pública de Wompi debe comenzar por "pub_test_".',
        );
      }
      if (input.privateKey && !input.privateKey.startsWith('prv_test_')) {
        throw new BadRequestException(
          'En Sandbox la Llave Privada de Wompi debe comenzar por "prv_test_".',
        );
      }
    }

    const current = await this.prisma.restaurant.findUniqueOrThrow({
      where: { id: staff.restaurantId },
      select: {
        wompiPrivateKey: true,
        wompiIntegritySecret: true,
        wompiEventsSecret: true,
      },
    });

    const nextIntegrity =
      input.integritySecret?.trim() || decryptSecret(current.wompiIntegritySecret) || '';
    if (!nextIntegrity) {
      throw new BadRequestException('El Secreto de Integridad de Wompi es obligatorio.');
    }

    await this.prisma.restaurant.update({
      where: { id: staff.restaurantId },
      data: {
        wompiEnv: input.env,
        wompiPublicKey: input.publicKey.trim(),
        wompiPrivateKey: input.privateKey?.trim()
          ? encryptSecret(input.privateKey.trim())
          : current.wompiPrivateKey || null,
        wompiIntegritySecret: encryptSecret(nextIntegrity),
        wompiEventsSecret: input.eventsSecret?.trim()
          ? encryptSecret(input.eventsSecret.trim())
          : current.wompiEventsSecret || null,
      },
    });

    await this.audit.record({
      restaurantId: staff.restaurantId,
      branchId: staff.branchId,
      actorUserId: staff.sub,
      actorRole: staff.role,
      action: 'WOMPI_CONFIG_UPDATED',
      entityType: 'Restaurant',
      entityId: staff.restaurantId,
      metadata: { env: input.env, publicKey: maskSecret(input.publicKey) },
    });

    const resolved = await this.resolveWompiConfig(staff.restaurantId);
    const connectivity = await this.testWompiConnectivity(resolved);
    const maskedConfig = await this.getWompiConfigForStaff(staff.restaurantId);
    return { config: maskedConfig, connectivity };
  }

  async testSavedWompiConnection(restaurantId: string) {
    const resolved = await this.resolveWompiConfig(restaurantId);
    return this.testWompiConnectivity(resolved);
  }

  async initiateGuestPayment(
    guest: GuestSessionJwtPayload,
    input: {
      method: PaymentMethod;
      splitMode: SplitMode;
      splitParts?: number;
      selectedItemIds?: string[];
      partialAmountCop?: number;
      tipPercent?: number;
      customTipCop?: number;
      couponCode?: string;
      idempotencyKey: string;
      redirectOrigin?: string;
      customerEmail?: string;
      customerName?: string;
    },
  ) {
    const existingTx = await this.prisma.paymentTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existingTx) {
      return { transaction: existingTx, deduplicated: true };
    }

    if (input.couponCode) {
      await this.sessionsService.applyCoupon(guest.sessionId, input.couponCode);
    }

    const summary = await this.sessionsService.getSessionSummary(guest.sessionId);
    if (summary.balanceCop <= 0) {
      throw new BadRequestException('La cuenta ya se encuentra totalmente pagada.');
    }
    if (summary.availableToPayCop <= 0) {
      throw new BadRequestException(
        'Hay un pago digital pendiente de confirmación en la mesa. Espera unos segundos o presiona Verificar.',
      );
    }

    let consumptionAmountCop = summary.availableToPayCop;
    let selectedItemIdsToSave: string[] = [];

    if (input.splitMode === 'EQUAL' && input.splitParts && input.splitParts > 1) {
      const shares = splitAmountEquallyCop(summary.availableToPayCop, input.splitParts);
      consumptionAmountCop = shares[0];
    } else if (input.splitMode === 'PARTIAL' && input.partialAmountCop) {
      const minPartial = Math.min(1000, summary.availableToPayCop);
      if (input.partialAmountCop < minPartial) {
        throw new BadRequestException(`El abono mínimo permitido es ${minPartial} COP.`);
      }
      consumptionAmountCop = Math.min(summary.availableToPayCop, input.partialAmountCop);
    } else if (input.splitMode === 'BY_ITEMS') {
      if (!input.selectedItemIds?.length) {
        throw new BadRequestException('Selecciona al menos un plato pendiente por pagar.');
      }
      const selectedItems = summary.items.filter(
        (it) => input.selectedItemIds!.includes(it.id) && it.status !== 'CANCELLED' && !it.isPaid,
      );
      if (selectedItems.length === 0) {
        throw new BadRequestException('Los ítems seleccionados ya fueron pagados o anulados.');
      }
      selectedItemIdsToSave = selectedItems.map((it) => it.id);
      const selectedSummary = calculateColombianBillSummary(
        selectedItems.map((it) => ({
          unitPriceCop: it.unitPriceCop,
          modifiersTotalCop: it.modifiersTotalCop,
          quantity: it.quantity,
          taxType: it.taxType as TaxType,
          taxIncluded: it.taxIncluded,
          isComplimentary: it.isComplimentary,
        })),
      );
      const preDiscountTotal = summary.totalCop + summary.discountCop;
      const discountFactor = preDiscountTotal > 0 ? summary.totalCop / preDiscountTotal : 1;
      const discountedItemsTotal = Math.round(selectedSummary.totalConsumptionCop * discountFactor);
      consumptionAmountCop = Math.min(summary.availableToPayCop, discountedItemsTotal);
    }

    const baseRatio =
      summary.totalCop > 0 ? summary.subtotalBaseCop / summary.totalCop : 0.92;
    const proportionalBase = Math.round(consumptionAmountCop * baseRatio);
    const tipCop = calculateVoluntaryTipCop(proportionalBase, {
      tipPercent: input.tipPercent,
      customTipCop: input.customTipCop,
    });

    const isDigital = this.isDigitalMethod(input.method);
    const reference = `GASTRO-${guest.sessionId.slice(-6)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const totalChargeCop = consumptionAmountCop + tipCop;

    const cfg = await this.resolveWompiConfig(guest.restaurantId);
    if (isDigital && cfg.env === 'production' && totalChargeCop < 1500) {
      throw new BadRequestException(
        'Wompi Colombia requiere un monto mínimo de $1.500 COP para transacciones electrónicas.',
      );
    }

    const tx = await this.prisma.paymentTransaction.create({
      data: {
        restaurantId: guest.restaurantId,
        branchId: guest.branchId,
        tableSessionId: guest.sessionId,
        method: input.method,
        splitMode: input.splitMode,
        amountCop: consumptionAmountCop,
        tipCop,
        selectedItemIdsJson: JSON.stringify(selectedItemIdsToSave),
        status: isDigital ? 'VERIFYING' : 'INITIATED',
        idempotencyKey: input.idempotencyKey,
        providerReference: reference,
        expiresAt: isDigital ? new Date(Date.now() + 15 * 60 * 1000) : null,
      },
    });

    await this.prisma.$transaction([
      this.prisma.tableSession.update({
        where: { id: guest.sessionId },
        data: { status: 'PAYMENT_PENDING' },
      }),
      this.prisma.table.update({
        where: { id: summary.tableId },
        data: { status: 'PAYMENT_PENDING' },
      }),
    ]);

    this.realtime.emitTableStatus(guest.restaurantId, guest.branchId, {
      tableId: summary.tableId,
      status: 'PAYMENT_PENDING',
      publicColor: 'RED',
      publicLabel: 'Ocupada',
    });

    this.realtime.emitPaymentUpdated(guest.restaurantId, guest.branchId, guest.sessionId, {
      transactionId: tx.id,
      method: tx.method,
      status: tx.status,
      amountCop: tx.amountCop,
      tipCop: tx.tipCop,
    });

    if (isDigital) {
      const amountInCents = toWompiCents(totalChargeCop);
      const signatureIntegrity = this.computeWompiIntegritySignature(
        reference,
        amountInCents,
        cfg.integritySecret,
      );

      let redirectUrl: string | undefined;
      if (input.redirectOrigin && summary.table?.codeToken) {
        const cleanOrigin = input.redirectOrigin.replace(/\/+$/, '');
        const isHttps = cleanOrigin.startsWith('https://');
        const isSandboxLocalhost =
          cfg.env === 'sandbox' &&
          /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(cleanOrigin);
        if (isHttps || isSandboxLocalhost) {
          redirectUrl = `${cleanOrigin}/m/${summary.table.codeToken}`;
        }
      }

      const queryParts = [
        `public-key=${encodeURIComponent(cfg.publicKey)}`,
        `currency=COP`,
        `amount-in-cents=${encodeURIComponent(String(amountInCents))}`,
        `reference=${encodeURIComponent(reference)}`,
        `signature:integrity=${encodeURIComponent(signatureIntegrity)}`,
      ];
      if (redirectUrl) {
        queryParts.push(`redirect-url=${encodeURIComponent(redirectUrl)}`);
      }
      if (input.customerEmail) {
        queryParts.push(`customer-data:email=${encodeURIComponent(input.customerEmail)}`);
      }
      if (input.customerName) {
        queryParts.push(`customer-data:full-name=${encodeURIComponent(input.customerName)}`);
      }

      return {
        transaction: tx,
        wompiCheckout: {
          env: cfg.env,
          configured: cfg.isRealConfigured,
          hasPrivateKey: Boolean(cfg.privateKey),
          publicKey: cfg.publicKey,
          currency: 'COP',
          amountInCents,
          reference,
          signatureIntegrity,
          redirectUrl,
          checkoutUrl: `https://checkout.wompi.co/p/?${queryParts.join('&')}`,
          customerEmail: input.customerEmail || undefined,
          customerName: input.customerName || undefined,
        },
      };
    }

    return {
      transaction: tx,
      message: 'Solicitud de pago en físico enviada al mesero y recepción.',
    };
  }

  /**
   * Consulta directamente a Wompi HTTPS API (/v1/transactions/:id o ?reference=...)
   * para verificar pagos reales sin depender de un webhook HTTPS en localhost/LAN.
   */
  async verifyGuestWompiPayment(
    guest: GuestSessionJwtPayload,
    input: { transactionId?: string; wompiTransactionId?: string; reference?: string },
  ) {
    const tx = await this.prisma.paymentTransaction.findFirst({
      where: {
        tableSessionId: guest.sessionId,
        ...(input.transactionId ? { id: input.transactionId } : {}),
        ...(input.reference ? { providerReference: input.reference } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!tx) {
      throw new NotFoundException('No se encontró una transacción pendiente para esta mesa.');
    }

    if (tx.status === 'APPROVED' || tx.status === 'REJECTED') {
      const summary = await this.sessionsService.getSessionSummary(tx.tableSessionId);
      return { ok: true, idempotent: true, status: tx.status, session: summary };
    }

    const cfg = await this.resolveWompiConfig(guest.restaurantId);
    if (!cfg.isRealConfigured) {
      throw new BadRequestException(
        'La pasarela Wompi aún no tiene llaves reales configuradas en este restaurante.',
      );
    }

    const authHeaders: Record<string, string> = {};
    if (cfg.privateKey) {
      authHeaders.Authorization = `Bearer ${cfg.privateKey}`;
    }

    type WompiApiTx = {
      id: string;
      reference?: string;
      amount_in_cents?: number;
      currency?: string;
      status?: string;
      status_message?: string | null;
      payment_method_type?: string;
    };

    let wompiTx: WompiApiTx | null = null;

    if (input.wompiTransactionId) {
      const res = await fetch(
        `${cfg.apiBaseUrl}/transactions/${encodeURIComponent(input.wompiTransactionId)}`,
        { headers: authHeaders, signal: AbortSignal.timeout(10000) },
      );
      if (res.ok) {
        const json = (await res.json()) as { data?: WompiApiTx };
        wompiTx = json.data ?? null;
      }
    } else if (cfg.privateKey && tx.providerReference) {
      const res = await fetch(
        `${cfg.apiBaseUrl}/transactions?reference=${encodeURIComponent(tx.providerReference)}`,
        { headers: authHeaders, signal: AbortSignal.timeout(10000) },
      );
      if (res.ok) {
        const json = (await res.json()) as {
          data?: WompiApiTx[] | WompiApiTx;
        };
        if (Array.isArray(json.data)) {
          wompiTx =
            json.data.find((t) => (t.status || '').toUpperCase() === 'APPROVED') ??
            json.data[0] ??
            null;
        } else {
          wompiTx = json.data ?? null;
        }
      }
    }

    if (!wompiTx) {
      return {
        ok: false,
        pending: true,
        status: tx.status,
        message: cfg.privateKey
          ? 'Wompi todavía está procesando el pago. Si ya lo completaste, intenta verificar de nuevo en unos segundos.'
          : 'Completa el pago desde el módulo emergente de Wompi o configura la Llave Privada (prv_...) en /staff para consultar por referencia.',
      };
    }

    if (wompiTx.reference && tx.providerReference && wompiTx.reference !== tx.providerReference) {
      throw new BadRequestException('La referencia reportada por Wompi no corresponde a este cobro.');
    }

    const expectedCents = toWompiCents(tx.amountCop + tx.tipCop);
    if (
      typeof wompiTx.amount_in_cents === 'number' &&
      wompiTx.amount_in_cents !== expectedCents
    ) {
      throw new BadRequestException('El monto verificado en Wompi no coincide con el cobro.');
    }

    const wompiStatus = (wompiTx.status || 'PENDING').toUpperCase();
    if (wompiStatus === 'PENDING') {
      return {
        ok: true,
        pending: true,
        status: 'VERIFYING',
        wompiStatus,
        message: 'Pago en validación por entidad bancaria / Nequi / PSE...',
      };
    }

    const nextStatus = wompiStatus === 'APPROVED' ? 'APPROVED' : 'REJECTED';
    await this.prisma.paymentTransaction.update({
      where: { id: tx.id },
      data: {
        status: nextStatus,
        webhookPayloadJson: JSON.stringify({ verifiedViaApi: true, wompiTx }),
      },
    });

    if (nextStatus === 'APPROVED') {
      await this.markSelectedItemsPaid(tx.id, tx.selectedItemIdsJson);
    } else {
      await this.restoreTableOpenIfNoVerifying(tx.tableSessionId);
    }

    const refreshed = await this.finalizeSessionIfSettled(tx.tableSessionId);
    return {
      ok: true,
      pending: false,
      status: nextStatus,
      wompiStatus,
      statusMessage: wompiTx.status_message || null,
      receiptToken: this.sessionsService.signReceiptToken(tx.tableSessionId),
      session: refreshed,
    };
  }

  private async markSelectedItemsPaid(txId: string, selectedItemIdsJson?: string | null) {
    if (!selectedItemIdsJson) return;
    try {
      const ids = JSON.parse(selectedItemIdsJson) as string[];
      if (Array.isArray(ids) && ids.length > 0) {
        await this.prisma.orderItem.updateMany({
          where: { id: { in: ids }, isPaid: false },
          data: { isPaid: true, paidTransactionId: txId },
        });
      }
    } catch {
      // Ignorar JSON malformado
    }
  }

  /**
   * Simulador Sandbox para pruebas automatizadas E2E con webhook HMAC-SHA256.
   */
  async simulateSandboxWompiResult(
    guestSessionId: string,
    transactionId: string,
    outcome: 'APPROVED' | 'DECLINED',
  ) {
    const tx = await this.prisma.paymentTransaction.findFirst({
      where: { id: transactionId, tableSessionId: guestSessionId },
    });
    if (!tx || !tx.providerReference) {
      throw new NotFoundException('Transacción digital no encontrada para esta mesa.');
    }
    const cfg = await this.resolveWompiConfig(tx.restaurantId);
    if (cfg.env !== 'sandbox') {
      throw new BadRequestException('Simulador disponible únicamente en modo Sandbox.');
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const amountInCents = toWompiCents(tx.amountCop + tx.tipCop);
    const wompiTxId = `wompi_tx_${tx.id.slice(-8)}`;
    const checksum = this.computeLegacyWebhookChecksum(
      wompiTxId,
      outcome,
      amountInCents,
      timestamp,
      cfg.eventsSecret,
    );

    return this.handleWompiWebhook(
      {
        event: 'transaction.updated',
        timestamp,
        signature: { checksum },
        data: {
          transaction: {
            id: wompiTxId,
            reference: tx.providerReference,
            amount_in_cents: amountInCents,
            status: outcome,
            payment_method_type: tx.method,
          },
        },
      },
      checksum,
    );
  }

  async handleWompiWebhook(
    payload: {
      event?: string;
      timestamp?: number;
      signature?: { checksum?: string; properties?: string[] };
      data?: {
        transaction?: {
          id: string;
          reference: string;
          amount_in_cents: number;
          status: string;
          payment_method_type?: string;
        };
      };
    },
    headerChecksum?: string,
  ) {
    const txData = payload?.data?.transaction;
    if (!txData?.reference || !txData?.id || !payload.timestamp) {
      throw new BadRequestException('Payload de webhook Wompi incompleto.');
    }

    const tx = await this.prisma.paymentTransaction.findFirst({
      where: { providerReference: txData.reference },
    });
    if (!tx) throw new NotFoundException('Transacción no encontrada para la referencia.');

    const cfg = await this.resolveWompiConfig(tx.restaurantId);
    const receivedChecksum = (headerChecksum || payload.signature?.checksum || '').trim().toLowerCase();

    const expectedChecksum = payload.signature?.properties?.length
      ? this.computeDynamicWompiWebhookChecksum(
          (payload.data ?? {}) as Record<string, unknown>,
          payload.signature.properties,
          payload.timestamp,
          cfg.eventsSecret,
        ).toLowerCase()
      : this.computeLegacyWebhookChecksum(
          txData.id,
          txData.status,
          txData.amount_in_cents,
          payload.timestamp,
          cfg.eventsSecret,
        ).toLowerCase();

    const recvBuf = Buffer.from(receivedChecksum, 'utf8');
    const expBuf = Buffer.from(expectedChecksum, 'utf8');
    const valid = recvBuf.length === expBuf.length && crypto.timingSafeEqual(recvBuf, expBuf);
    if (!receivedChecksum || !valid) {
      throw new UnauthorizedException('Firma HMAC del webhook inválida.');
    }

    if (tx.status === 'APPROVED' || tx.status === 'REJECTED') {
      return { ok: true, idempotent: true, status: tx.status };
    }

    const nextStatus = txData.status === 'APPROVED' ? 'APPROVED' : 'REJECTED';
    await this.prisma.paymentTransaction.update({
      where: { id: tx.id },
      data: {
        status: nextStatus,
        webhookPayloadJson: JSON.stringify(payload),
      },
    });

    if (nextStatus === 'APPROVED') {
      await this.markSelectedItemsPaid(tx.id, tx.selectedItemIdsJson);
    } else {
      await this.restoreTableOpenIfNoVerifying(tx.tableSessionId);
    }

    const refreshed = await this.finalizeSessionIfSettled(tx.tableSessionId);
    return { ok: true, status: nextStatus, session: refreshed };
  }

  async cancelPendingGuestPayment(guest: GuestSessionJwtPayload, transactionId: string) {
    const tx = await this.prisma.paymentTransaction.findFirst({
      where: {
        id: transactionId,
        tableSessionId: guest.sessionId,
        status: { in: ['VERIFYING', 'INITIATED'] },
      },
    });
    if (!tx) {
      throw new NotFoundException('No se encontró un intento de pago pendiente para cancelar.');
    }

    await this.prisma.paymentTransaction.update({
      where: { id: tx.id },
      data: { status: 'EXPIRED' },
    });

    await this.restoreTableOpenIfNoVerifying(tx.tableSessionId);
    const refreshed = await this.sessionsService.getSessionSummary(tx.tableSessionId);

    this.realtime.emitPaymentUpdated(tx.restaurantId, tx.branchId, tx.tableSessionId, {
      sessionId: tx.tableSessionId,
      transactionId: tx.id,
      status: 'EXPIRED',
      balanceCop: refreshed.balanceCop,
    });

    return { ok: true, session: refreshed };
  }

  private async restoreTableOpenIfNoVerifying(sessionId: string) {
    const pendingCount = await this.prisma.paymentTransaction.count({
      where: { tableSessionId: sessionId, status: { in: ['VERIFYING', 'INITIATED'] } },
    });
    if (pendingCount > 0) return;

    const session = await this.prisma.tableSession.findUnique({ where: { id: sessionId } });
    if (!session || session.status === 'CLOSED') return;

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

  async confirmPhysicalPaymentByStaff(
    staff: StaffJwtPayload,
    sessionId: string,
    input: {
      method: 'CASH' | 'POS_CARD';
      amountCop?: number;
      tipCop?: number;
      cashReceivedCop?: number;
      applyCashRounding?: boolean;
      idempotencyKey: string;
    },
  ) {
    const existing = await this.prisma.paymentTransaction.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) return { transaction: existing, deduplicated: true };

    const session = await this.sessionsService.getSessionSummary(sessionId, {
      restaurantId: staff.restaurantId,
      branchId: staff.branchId,
    });
    if (session.balanceCop <= 0) {
      throw new BadRequestException('La cuenta ya se encuentra totalmente pagada.');
    }

    const restaurant = await this.prisma.restaurant.findUnique({
      where: { id: staff.restaurantId },
    });
    const roundingStep = (restaurant?.cashRoundingStep === 100 ? 100 : 50) as 50 | 100;

    const amountDueConsumption = Math.min(
      session.balanceCop,
      input.amountCop ?? session.balanceCop,
    );
    if (amountDueConsumption <= 0) {
      throw new BadRequestException('El monto a cobrar debe ser mayor a $0 COP.');
    }
    const tipCop = Math.max(0, input.tipCop ?? 0);

    const rawCollectCop = amountDueConsumption + tipCop;
    let totalCollectCop = rawCollectCop;
    let roundingAdjustmentCop = 0;
    if (input.method === 'CASH' && input.applyCashRounding) {
      totalCollectCop = roundCashCop(rawCollectCop, roundingStep);
      roundingAdjustmentCop = totalCollectCop - rawCollectCop;
    }

    const cashReceivedCop =
      input.method === 'CASH' ? input.cashReceivedCop ?? totalCollectCop : null;
    const changeCop =
      input.method === 'CASH' && cashReceivedCop !== null
        ? calculateCashChangeCop(totalCollectCop, cashReceivedCop)
        : null;

    await this.prisma.paymentTransaction.updateMany({
      where: {
        tableSessionId: session.id,
        status: 'INITIATED',
        method: { in: ['CASH', 'POS_CARD'] },
      },
      data: { status: 'EXPIRED' },
    });

    const tx = await this.prisma.paymentTransaction.create({
      data: {
        restaurantId: staff.restaurantId,
        branchId: staff.branchId,
        tableSessionId: session.id,
        method: input.method,
        splitMode: amountDueConsumption < session.balanceCop ? 'PARTIAL' : 'FULL',
        amountCop: amountDueConsumption,
        tipCop,
        roundingAdjustmentCop,
        cashReceivedCop,
        changeCop,
        status: 'APPROVED',
        idempotencyKey: input.idempotencyKey,
        providerReference: `CASH-${Date.now()}`,
      },
    });

    await this.audit.record({
      restaurantId: staff.restaurantId,
      branchId: staff.branchId,
      actorUserId: staff.sub,
      actorRole: staff.role,
      action: 'CASH_CLOSE',
      entityType: 'PaymentTransaction',
      entityId: tx.id,
      metadata: {
        method: input.method,
        amountCop: amountDueConsumption,
        tipCop,
        cashReceivedCop,
        changeCop,
      },
    });

    const refreshedSession = await this.finalizeSessionIfSettled(session.id);
    return { transaction: tx, changeCop, session: refreshedSession };
  }

  private async finalizeSessionIfSettled(sessionId: string) {
    const updated = await this.sessionsService.recalculateSessionTotals(sessionId);
    const sessionWithTable = await this.prisma.tableSession.findUnique({
      where: { id: sessionId },
      include: { table: true },
    });
    if (!sessionWithTable) return updated;

    if (updated.balanceCop <= 0 && updated.status !== 'CLOSED') {
      await this.prisma.$transaction([
        this.prisma.tableSession.update({
          where: { id: updated.id },
          data: { status: 'CLOSED', closedAt: new Date() },
        }),
        this.prisma.table.update({
          where: { id: sessionWithTable.tableId },
          data: { status: 'CLEANING' },
        }),
        this.prisma.table.updateMany({
          where: { mergedIntoTableId: sessionWithTable.tableId, status: 'MERGED' },
          data: { status: 'CLEANING', mergedIntoTableId: null },
        }),
      ]);

      await this.cache.set(`revoked_session:${updated.id}`, '1', 24 * 3600);
      await this.cache.del(`cart:${updated.id}`);

      this.realtime.emitTableStatus(updated.restaurantId, updated.branchId, {
        tableId: sessionWithTable.tableId,
        status: 'CLEANING',
        publicColor: 'RED',
        publicLabel: 'No disponible',
      });

      await this.billingService.issueInvoiceForSession(updated.id, {
        docType:
          sessionWithTable.desiredDocType === 'FEV' ? 'FEV' : 'ELECTRONIC_POS',
        customerDocType: sessionWithTable.desiredCustomerDocType || 'CONSUMIDOR_FINAL',
        customerDocNumber:
          sessionWithTable.desiredCustomerDocNumber || CONSUMIDOR_FINAL_DOC,
        customerName: sessionWithTable.desiredCustomerName || CONSUMIDOR_FINAL_NAME,
        customerEmail: sessionWithTable.desiredCustomerEmail || undefined,
      });
    }

    this.realtime.emitPaymentUpdated(updated.restaurantId, updated.branchId, updated.id, {
      sessionId: updated.id,
      balanceCop: updated.balanceCop,
      paidCop: updated.paidCop,
      tipCop: updated.tipCop,
      settled: updated.balanceCop <= 0,
      receiptToken: this.sessionsService.signReceiptToken(updated.id),
    });

    return this.sessionsService.getSessionSummary(updated.id);
  }
}

@Controller('api/payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('guest/initiate')
  @UseGuards(GuestAuthGuard)
  initiateGuest(@CurrentGuest() guest: GuestSessionJwtPayload, @Body() body: unknown) {
    const parsed = initiatePaymentSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.paymentsService.initiateGuestPayment(guest, parsed.data);
  }

  @Post('guest/verify-wompi')
  @UseGuards(GuestAuthGuard)
  verifyGuestWompi(@CurrentGuest() guest: GuestSessionJwtPayload, @Body() body: unknown) {
    const parsed = verifyWompiPaymentSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.paymentsService.verifyGuestWompiPayment(guest, parsed.data);
  }

  @Post('guest/cancel-pending/:txId')
  @UseGuards(GuestAuthGuard)
  cancelPendingGuest(
    @CurrentGuest() guest: GuestSessionJwtPayload,
    @Param('txId') txId: string,
  ) {
    return this.paymentsService.cancelPendingGuestPayment(guest, txId);
  }

  @Get('staff/wompi-config')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  getWompiConfig(@CurrentStaff() staff: StaffJwtPayload) {
    return this.paymentsService.getWompiConfigForStaff(staff.restaurantId);
  }

  @Post('staff/wompi-config')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  updateWompiConfig(@CurrentStaff() staff: StaffJwtPayload, @Body() body: unknown) {
    const parsed = updateWompiConfigSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.paymentsService.updateWompiConfigByStaff(staff, parsed.data);
  }

  @Post('staff/wompi-test-connection')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  testWompiConnection(@CurrentStaff() staff: StaffJwtPayload) {
    return this.paymentsService.testSavedWompiConnection(staff.restaurantId);
  }

  @Post('sandbox/simulate-wompi/:txId')
  @UseGuards(GuestAuthGuard)
  simulateSandbox(
    @CurrentGuest() guest: GuestSessionJwtPayload,
    @Param('txId') txId: string,
    @Body() body: { outcome?: 'APPROVED' | 'DECLINED' },
  ) {
    return this.paymentsService.simulateSandboxWompiResult(
      guest.sessionId,
      txId,
      body?.outcome === 'DECLINED' ? 'DECLINED' : 'APPROVED',
    );
  }

  @Post('webhooks/wompi')
  wompiWebhook(
    @Body() body: Record<string, unknown>,
    @Headers('x-event-checksum') checksum?: string,
  ) {
    return this.paymentsService.handleWompiWebhook(body as never, checksum);
  }

  @Post('staff/confirm-physical/:sessionId')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  confirmPhysical(
    @CurrentStaff() staff: StaffJwtPayload,
    @Param('sessionId') sessionId: string,
    @Body()
    body: {
      method: 'CASH' | 'POS_CARD';
      amountCop?: number;
      tipCop?: number;
      cashReceivedCop?: number;
      applyCashRounding?: boolean;
      idempotencyKey: string;
    },
  ) {
    if (!body?.idempotencyKey || (body.method !== 'CASH' && body.method !== 'POS_CARD')) {
      throw new BadRequestException('Método físico e idempotencyKey son obligatorios.');
    }
    return this.paymentsService.confirmPhysicalPaymentByStaff(staff, sessionId, body);
  }
}

@Module({
  imports: [AuthModule, SessionsModule, BillingModule],
  controllers: [PaymentsController],
  providers: [PaymentsService],
  exports: [PaymentsService],
})
export class PaymentsModule {}
