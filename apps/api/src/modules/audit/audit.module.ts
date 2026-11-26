import { Global, Injectable, Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface AuditEntryInput {
  restaurantId: string;
  branchId: string;
  actorUserId?: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  reason?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(entry: AuditEntryInput) {
    return this.prisma.auditLog.create({
      data: {
        restaurantId: entry.restaurantId,
        branchId: entry.branchId,
        actorUserId: entry.actorUserId ?? null,
        actorRole: entry.actorRole,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        reason: entry.reason ?? null,
        metadataJson: JSON.stringify(entry.metadata ?? {}),
      },
    });
  }

  async list(restaurantId: string, branchId: string, limit = 100) {
    return this.prisma.auditLog.findMany({
      where: { restaurantId, branchId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}

@Global()
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
