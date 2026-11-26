import { Controller, Get, Module } from '@nestjs/common';
import { PrismaModule } from './modules/prisma/prisma.module';
import { CacheStoreService, RealtimeModule } from './modules/realtime/realtime.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { TablesModule } from './modules/tables/tables.module';
import { SessionsModule } from './modules/sessions/sessions.module';
import { MenuModule } from './modules/menu/menu.module';
import { CartModule } from './modules/cart/cart.module';
import { OrdersModule } from './modules/orders/orders.module';
import { KdsModule } from './modules/kds/kds.module';
import { BillingModule } from './modules/billing/billing.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';

@Controller('api/health')
export class HealthController {
  constructor(private readonly cache: CacheStoreService) {}

  @Get()
  check() {
    return {
      status: 'ok',
      service: 'gastro-qr-api',
      redisConnected: this.cache.isRedisConnected(),
      timestamp: new Date().toISOString(),
    };
  }
}

@Module({
  imports: [
    PrismaModule,
    RealtimeModule,
    AuditModule,
    AuthModule,
    TablesModule,
    SessionsModule,
    MenuModule,
    CartModule,
    OrdersModule,
    KdsModule,
    BillingModule,
    PaymentsModule,
    AnalyticsModule,
  ],
  controllers: [HealthController],
})
export class AppModule {}
