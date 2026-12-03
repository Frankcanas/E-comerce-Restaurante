import {
  Controller,
  Get,
  Header,
  Injectable,
  Module,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthModule, StaffAuthGuard } from '../auth/auth.module';
import { CurrentStaff, Roles, type StaffJwtPayload } from '../../common/auth.decorators';

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async getDashboardMetrics(
    restaurantId: string,
    branchId: string,
    fromIso?: string,
    toIso?: string,
  ) {
    const from = fromIso ? new Date(fromIso) : new Date(Date.now() - 30 * 24 * 3600 * 1000);
    const to = toIso ? new Date(toIso) : new Date();

    const [closedSessions, payments, orderItems, audits] = await Promise.all([
      this.prisma.tableSession.findMany({
        where: {
          restaurantId,
          branchId,
          status: 'CLOSED',
          closedAt: { gte: from, lte: to },
        },
      }),
      this.prisma.paymentTransaction.findMany({
        where: {
          restaurantId,
          branchId,
          status: 'APPROVED',
          createdAt: { gte: from, lte: to },
        },
      }),
      this.prisma.orderItem.findMany({
        where: {
          tableSession: { restaurantId, branchId },
          createdAt: { gte: from, lte: to },
        },
      }),
      this.prisma.auditLog.findMany({
        where: {
          restaurantId,
          branchId,
          createdAt: { gte: from, lte: to },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);

    const netSalesCop = closedSessions.reduce((acc, s) => acc + s.subtotalBaseCop, 0);
    const impoconsumoCop = closedSessions.reduce((acc, s) => acc + s.impoconsumoCop, 0);
    const vatCop = closedSessions.reduce((acc, s) => acc + s.vatCop, 0);
    const totalDiscountsCop = closedSessions.reduce((acc, s) => acc + s.discountCop, 0);

    const paymentsByMethod: Record<string, { count: number; amountCop: number; tipCop: number }> = {};
    let cashTipsCop = 0;
    let digitalTipsCop = 0;
    let roundingAdjustmentCop = 0;

    for (const p of payments) {
      if (!paymentsByMethod[p.method]) {
        paymentsByMethod[p.method] = { count: 0, amountCop: 0, tipCop: 0 };
      }
      paymentsByMethod[p.method].count += 1;
      paymentsByMethod[p.method].amountCop += p.amountCop;
      paymentsByMethod[p.method].tipCop += p.tipCop;
      roundingAdjustmentCop += p.roundingAdjustmentCop ?? 0;

      if (p.method === 'CASH') cashTipsCop += p.tipCop;
      else digitalTipsCop += p.tipCop;
    }

    const dishStats = new Map<string, { name: string; quantity: number; revenueCop: number }>();
    const stationPrepStats = new Map<string, { totalMin: number; count: number }>();
    const hourlyOrders = new Array<number>(24).fill(0);

    let cancelledCount = 0;
    let cancelledValueCop = 0;
    let complimentaryCount = 0;
    let complimentaryValueCop = 0;

    for (const item of orderItems) {
      const value = (item.unitPriceCop + item.modifiersTotalCop) * item.quantity;
      if (item.status === 'CANCELLED') {
        cancelledCount += item.quantity;
        cancelledValueCop += value;
        continue;
      }
      if (item.isComplimentary) {
        complimentaryCount += item.quantity;
        complimentaryValueCop += value;
      }

      const prev = dishStats.get(item.itemName) ?? { name: item.itemName, quantity: 0, revenueCop: 0 };
      prev.quantity += item.quantity;
      prev.revenueCop += item.isComplimentary ? 0 : value;
      dishStats.set(item.itemName, prev);

      if (item.readyAt) {
        const diffMin = Math.max(
          1,
          (item.readyAt.getTime() - item.createdAt.getTime()) / 60000,
        );
        const st = stationPrepStats.get(item.station) ?? { totalMin: 0, count: 0 };
        st.totalMin += diffMin;
        st.count += 1;
        stationPrepStats.set(item.station, st);
      }

      const bogotaHour = Number(
        new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Bogota',
          hour: '2-digit',
          hour12: false,
        }).format(item.createdAt),
      ) % 24;
      hourlyOrders[bogotaHour] += item.quantity;
    }

    const topItems = Array.from(dishStats.values())
      .sort((a, b) => b.quantity - a.quantity)
      .slice(0, 10);

    const avgPrepMinutesByStation = Array.from(stationPrepStats.entries()).map(([station, v]) => ({
      station,
      avgMinutes: Number((v.totalMin / v.count).toFixed(1)),
      completedCount: v.count,
    }));

    return {
      period: { from: from.toISOString(), to: to.toISOString() },
      kpis: {
        closedTablesCount: closedSessions.length,
        netSalesCop,
        impoconsumoCop,
        vatCop,
        totalDiscountsCop,
        totalTipsCop: cashTipsCop + digitalTipsCop,
        cashTipsCop,
        digitalTipsCop,
        roundingAdjustmentCop,
      },
      paymentsByMethod,
      cancellationsSummary: {
        cancelledCount,
        cancelledValueCop,
        complimentaryCount,
        complimentaryValueCop,
      },
      topItems,
      avgPrepMinutesByStation,
      peakHours: hourlyOrders.map((count, hour) => ({
        hourLabel: `${String(hour).padStart(2, '0')}:00`,
        itemsCount: count,
      })),
      recentAudits: audits,
    };
  }

  async exportDailyCloseCsv(restaurantId: string, branchId: string, fromIso?: string, toIso?: string) {
    const metrics = await this.getDashboardMetrics(restaurantId, branchId, fromIso, toIso);
    const lines = [
      'Concepto,Valor',
      `Mesas Cerradas,${metrics.kpis.closedTablesCount}`,
      `Venta Neta (COP),${metrics.kpis.netSalesCop}`,
      `Impoconsumo (COP),${metrics.kpis.impoconsumoCop}`,
      `IVA (COP),${metrics.kpis.vatCop}`,
      `Descuentos (COP),${metrics.kpis.totalDiscountsCop}`,
      `Propinas Efectivo (COP),${metrics.kpis.cashTipsCop}`,
      `Propinas Digitales (COP),${metrics.kpis.digitalTipsCop}`,
      `Ajuste Redondeo Efectivo (COP),${metrics.kpis.roundingAdjustmentCop}`,
      '',
      'Metodo de Pago,Transacciones,Consumo (COP),Propinas (COP)',
      ...Object.entries(metrics.paymentsByMethod).map(
        ([method, v]) => `${method},${v.count},${v.amountCop},${v.tipCop}`,
      ),
    ];
    return lines.join('\n');
  }
}

@Controller('api/analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get('dashboard')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  dashboard(
    @CurrentStaff() staff: StaffJwtPayload,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.analyticsService.getDashboardMetrics(
      staff.restaurantId,
      staff.branchId,
      from,
      to,
    );
  }

  @Get('export-csv')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="cierre-caja-gastro-qr.csv"')
  exportCsv(
    @CurrentStaff() staff: StaffJwtPayload,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.analyticsService.exportDailyCloseCsv(
      staff.restaurantId,
      staff.branchId,
      from,
      to,
    );
  }
}

@Module({
  imports: [AuthModule],
  controllers: [AnalyticsController],
  providers: [AnalyticsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
