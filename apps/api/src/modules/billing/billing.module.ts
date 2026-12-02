import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  OnModuleInit,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import crypto from 'node:crypto';
import {
  CONSUMIDOR_FINAL_DOC,
  CONSUMIDOR_FINAL_NAME,
  creditNoteSchema,
  issueInvoiceSchema,
  TIP_LEGAL_NOTICE_CO,
  type DianProviderName,
  type FiscalDocType,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.module';
import { AuditService } from '../audit/audit.module';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import { GuestAuthGuard, SessionsModule } from '../sessions/sessions.module';
import {
  CurrentGuest,
  CurrentStaff,
  Roles,
  type GuestSessionJwtPayload,
  type StaffJwtPayload,
} from '../../common/auth.decorators';

export interface DianTransmitRequest {
  invoiceId: string;
  tableSessionId: string;
  docType: FiscalDocType;
  customerDocType: string;
  customerDocNumber: string;
  customerName: string;
  customerEmail?: string | null;
  subtotalBaseCop: number;
  discountCop: number;
  impoconsumoCop: number;
  vatCop: number;
  tipCop: number;
  totalCop: number;
  referenceCufe?: string | null;
}

export interface DianTransmitResponse {
  accepted: boolean;
  cufeCude: string;
  invoiceNumber: string;
  pdfUrl: string;
  rawResponse: Record<string, unknown>;
}

export interface DianProviderAdapter {
  readonly name: DianProviderName;
  transmit(req: DianTransmitRequest): Promise<DianTransmitResponse>;
}

class SandboxDianAdapter implements DianProviderAdapter {
  readonly name: DianProviderName = 'SANDBOX';
  async transmit(req: DianTransmitRequest): Promise<DianTransmitResponse> {
    if (req.customerName.toUpperCase().includes('SIMULATE_DIAN_ERROR')) {
      throw new Error('Error simulado de conectividad con Proveedor Tecnológico DIAN.');
    }
    const prefix = req.docType === 'FEV' ? 'FEV' : req.docType === 'CREDIT_NOTE' ? 'NC' : 'POS';
    const seq = Math.floor(1000 + Math.random() * 9000);
    const hash = crypto
      .createHash('sha384')
      .update(`${req.invoiceId}:${Date.now()}`)
      .digest('hex')
      .slice(0, 32)
      .toUpperCase();
    return {
      accepted: true,
      cufeCude: `${req.docType === 'FEV' ? 'CUFE' : 'CUDE'}-SANDBOX-${hash}`,
      invoiceNumber: `${prefix}-${seq}`,
      pdfUrl: `/api/billing/receipt/${req.tableSessionId}`,
      rawResponse: { environment: 'sandbox', dianValidatedAt: new Date().toISOString() },
    };
  }
}

class ExternalProviderSkeletonAdapter implements DianProviderAdapter {
  constructor(readonly name: DianProviderName) {}
  async transmit(req: DianTransmitRequest): Promise<DianTransmitResponse> {
    const apiKey = process.env.DIAN_API_KEY;
    if (!apiKey) {
      throw new Error(
        `DIAN_API_KEY no configurada para el proveedor ${this.name}. Usa DIAN_PROVIDER=SANDBOX en pruebas o configura credenciales reales.`,
      );
    }
    // Punto de integración HTTP real hacia Siigo / Alegra / Dataico
    throw new Error(`Adaptador productivo ${this.name} requiere endpoint y resolución DIAN activa (${req.invoiceId}).`);
  }
}

@Injectable()
export class BillingService implements OnModuleInit {
  private readonly logger = new Logger(BillingService.name);
  private readonly adapters = new Map<DianProviderName, DianProviderAdapter>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
  ) {
    this.adapters.set('SANDBOX', new SandboxDianAdapter());
    this.adapters.set('SIIGO', new ExternalProviderSkeletonAdapter('SIIGO'));
    this.adapters.set('ALEGRA', new ExternalProviderSkeletonAdapter('ALEGRA'));
    this.adapters.set('DATAICO', new ExternalProviderSkeletonAdapter('DATAICO'));
  }

  onModuleInit() {
    this.logger.log(`BillingService inicializado (DIAN_PROVIDER=${process.env.DIAN_PROVIDER || 'SANDBOX'}).`);
  }

  async issueInvoiceForSession(
    sessionId: string,
    input: {
      docType: FiscalDocType;
      customerDocType: string;
      customerDocNumber: string;
      customerName: string;
      customerEmail?: string;
    },
    tenantFilter?: { restaurantId: string; branchId: string },
  ) {
    const session = await this.prisma.tableSession.findUnique({
      where: { id: sessionId },
      include: { restaurant: true },
    });
    if (
      !session ||
      (tenantFilter &&
        (session.restaurantId !== tenantFilter.restaurantId ||
          session.branchId !== tenantFilter.branchId))
    ) {
      throw new NotFoundException('Sesión no encontrada.');
    }
    if (session.totalCop <= 0) {
      throw new BadRequestException('La mesa aún no tiene consumos facturables.');
    }

    const existingActive = await this.prisma.electronicInvoice.findFirst({
      where: {
        tableSessionId: session.id,
        docType: { in: ['ELECTRONIC_POS', 'FEV'] },
        dianStatus: { in: ['QUEUED', 'SENT', 'ACCEPTED'] },
      },
    });
    if (existingActive) {
      return existingActive;
    }

    const providerName = (process.env.DIAN_PROVIDER || session.restaurant.dianProvider || 'SANDBOX') as DianProviderName;
    const totalWithTip = session.totalCop + session.tipCop;

    const invoice = await this.prisma.electronicInvoice.create({
      data: {
        restaurantId: session.restaurantId,
        branchId: session.branchId,
        tableSessionId: session.id,
        docType: input.docType,
        customerDocType: input.customerDocType || 'CONSUMIDOR_FINAL',
        customerDocNumber: input.customerDocNumber || CONSUMIDOR_FINAL_DOC,
        customerName: input.customerName || CONSUMIDOR_FINAL_NAME,
        customerEmail: input.customerEmail || null,
        subtotalBaseCop: session.subtotalBaseCop,
        discountCop: session.discountCop,
        impoconsumoCop: session.impoconsumoCop,
        vatCop: session.vatCop,
        tipCop: session.tipCop,
        totalCop: totalWithTip,
        provider: providerName,
        dianStatus: 'QUEUED',
      },
    });

    // Despacho asíncrono sin bloquear la caja ni al cliente
    setImmediate(() => {
      void this.processDianQueueJob(invoice.id);
    });

    return invoice;
  }

  async processDianQueueJob(
    invoiceId: string,
    tenantFilter?: { restaurantId: string; branchId: string },
  ) {
    const invoice = await this.prisma.electronicInvoice.findUnique({
      where: { id: invoiceId },
    });
    if (
      !invoice ||
      (tenantFilter &&
        (invoice.restaurantId !== tenantFilter.restaurantId ||
          invoice.branchId !== tenantFilter.branchId))
    ) {
      if (tenantFilter) throw new NotFoundException('Comprobante no encontrado.');
      return null;
    }

    const adapter =
      this.adapters.get(invoice.provider as DianProviderName) ?? this.adapters.get('SANDBOX')!;

    try {
      await this.prisma.electronicInvoice.update({
        where: { id: invoice.id },
        data: { dianStatus: 'SENT' },
      });

      const res = await adapter.transmit({
        invoiceId: invoice.id,
        tableSessionId: invoice.tableSessionId,
        docType: invoice.docType as FiscalDocType,
        customerDocType: invoice.customerDocType,
        customerDocNumber: invoice.customerDocNumber,
        customerName: invoice.customerName,
        customerEmail: invoice.customerEmail,
        subtotalBaseCop: invoice.subtotalBaseCop,
        discountCop: invoice.discountCop,
        impoconsumoCop: invoice.impoconsumoCop,
        vatCop: invoice.vatCop,
        tipCop: invoice.tipCop,
        totalCop: invoice.totalCop,
      });

      const accepted = await this.prisma.electronicInvoice.update({
        where: { id: invoice.id },
        data: {
          dianStatus: res.accepted ? 'ACCEPTED' : 'ERROR',
          cufeCude: res.cufeCude,
          invoiceNumber: res.invoiceNumber,
          pdfUrl: res.pdfUrl,
          payloadJson: JSON.stringify(res.rawResponse),
        },
      });

      this.realtime.emitInvoiceUpdated(
        invoice.restaurantId,
        invoice.branchId,
        invoice.tableSessionId,
        accepted,
      );
      return accepted;
    } catch (err) {
      const updated = await this.prisma.electronicInvoice.update({
        where: { id: invoice.id },
        data: {
          dianStatus: 'DIAN_PENDING_RETRY',
          retryCount: { increment: 1 },
          payloadJson: JSON.stringify({ error: String(err), failedAt: new Date().toISOString() }),
        },
      });
      this.realtime.emitInvoiceUpdated(
        invoice.restaurantId,
        invoice.branchId,
        invoice.tableSessionId,
        updated,
      );
      return updated;
    }
  }

  async issueCreditNote(staff: StaffJwtPayload, invoiceId: string, reason: string) {
    const original = await this.prisma.electronicInvoice.findFirst({
      where: {
        id: invoiceId,
        restaurantId: staff.restaurantId,
        branchId: staff.branchId,
      },
    });
    if (!original) throw new NotFoundException('Factura original no encontrada.');
    if (original.docType === 'CREDIT_NOTE') {
      throw new BadRequestException('No se puede emitir Nota Crédito sobre otra Nota Crédito.');
    }

    const creditNote = await this.prisma.electronicInvoice.create({
      data: {
        restaurantId: original.restaurantId,
        branchId: original.branchId,
        tableSessionId: original.tableSessionId,
        docType: 'CREDIT_NOTE',
        customerDocType: original.customerDocType,
        customerDocNumber: original.customerDocNumber,
        customerName: original.customerName,
        customerEmail: original.customerEmail,
        subtotalBaseCop: original.subtotalBaseCop,
        discountCop: original.discountCop,
        impoconsumoCop: original.impoconsumoCop,
        vatCop: original.vatCop,
        tipCop: original.tipCop,
        totalCop: original.totalCop,
        provider: original.provider,
        dianStatus: 'QUEUED',
        referenceInvoiceId: original.id,
        payloadJson: JSON.stringify({ reason, referenceCufe: original.cufeCude }),
      },
    });

    await this.audit.record({
      restaurantId: staff.restaurantId,
      branchId: staff.branchId,
      actorUserId: staff.sub,
      actorRole: staff.role,
      action: 'CREDIT_NOTE',
      entityType: 'ElectronicInvoice',
      entityId: creditNote.id,
      reason,
      metadata: { originalInvoiceId: original.id, cufeCude: original.cufeCude },
    });

    setImmediate(() => {
      void this.processDianQueueJob(creditNote.id);
    });

    return creditNote;
  }

  async listInvoices(restaurantId: string, branchId: string) {
    return this.prisma.electronicInvoice.findMany({
      where: { restaurantId, branchId },
      include: { tableSession: { include: { table: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async getThermalReceipt80mm(sessionId: string) {
    const session = await this.prisma.tableSession.findUnique({
      where: { id: sessionId },
      include: {
        restaurant: true,
        branch: true,
        table: true,
        items: { where: { status: { not: 'CANCELLED' } } },
        payments: { where: { status: 'APPROVED' } },
        invoices: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!session) throw new NotFoundException('Sesión no encontrada.');

    return {
      restaurant: session.restaurant,
      branch: session.branch,
      tableNumber: session.table.number,
      sessionId: session.id,
      openedAt: session.openedAt,
      closedAt: session.closedAt,
      items: session.items.map((it) => ({
        name: it.itemName,
        quantity: it.quantity,
        unitTotalCop: it.unitPriceCop + it.modifiersTotalCop,
        lineTotalCop: it.isComplimentary
          ? 0
          : (it.unitPriceCop + it.modifiersTotalCop) * it.quantity,
        isComplimentary: it.isComplimentary,
        alias: it.participantAlias,
      })),
      subtotalBaseCop: session.subtotalBaseCop,
      discountCop: session.discountCop,
      impoconsumoCop: session.impoconsumoCop,
      vatCop: session.vatCop,
      tipCop: session.tipCop,
      totalCop: session.totalCop + session.tipCop,
      paidCop: session.paidCop,
      balanceCop: session.balanceCop,
      payments: session.payments,
      invoice: session.invoices[0] ?? null,
      tipLegalNotice: TIP_LEGAL_NOTICE_CO,
    };
  }
}

@Controller('api/billing')
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Post('guest/issue')
  @UseGuards(GuestAuthGuard)
  guestIssue(@CurrentGuest() guest: GuestSessionJwtPayload, @Body() body: unknown) {
    const parsed = issueInvoiceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.billingService.issueInvoiceForSession(guest.sessionId, parsed.data);
  }

  @Post('staff/issue/:sessionId')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  staffIssue(
    @CurrentStaff() staff: StaffJwtPayload,
    @Param('sessionId') sessionId: string,
    @Body() body: unknown,
  ) {
    const parsed = issueInvoiceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.billingService.issueInvoiceForSession(sessionId, parsed.data, {
      restaurantId: staff.restaurantId,
      branchId: staff.branchId,
    });
  }

  @Post('staff/:invoiceId/retry')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  retryInvoice(
    @CurrentStaff() staff: StaffJwtPayload,
    @Param('invoiceId') invoiceId: string,
  ) {
    return this.billingService.processDianQueueJob(invoiceId, {
      restaurantId: staff.restaurantId,
      branchId: staff.branchId,
    });
  }

  @Post('staff/:invoiceId/credit-note')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  creditNote(
    @CurrentStaff() staff: StaffJwtPayload,
    @Param('invoiceId') invoiceId: string,
    @Body() body: unknown,
  ) {
    const parsed = creditNoteSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.billingService.issueCreditNote(staff, invoiceId, parsed.data.reason);
  }

  @Get('invoices')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  listInvoices(@CurrentStaff() staff: StaffJwtPayload) {
    return this.billingService.listInvoices(staff.restaurantId, staff.branchId);
  }

  @Get('receipt/:sessionId')
  getReceipt(@Param('sessionId') sessionId: string) {
    return this.billingService.getThermalReceipt80mm(sessionId);
  }
}

@Module({
  imports: [AuthModule, SessionsModule],
  controllers: [BillingController],
  providers: [BillingService],
  exports: [BillingService],
})
export class BillingModule {}
