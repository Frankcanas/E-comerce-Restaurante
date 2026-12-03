import { isHappyHourActive } from '@gastro-qr/shared';
import type { PrismaService } from '../modules/prisma/prisma.service';

export async function getKitchenQueueByStation(
  prisma: PrismaService,
  restaurantId: string,
  branchId: string,
): Promise<Record<string, number>> {
  const activeKitchenItems = await prisma.orderItem.groupBy({
    by: ['station'],
    where: {
      tableSession: { restaurantId, branchId },
      status: { in: ['RECEIVED', 'PREPARING'] },
    },
    _count: { _all: true },
  });

  const queueByStation: Record<string, number> = {};
  for (const row of activeKitchenItems) {
    queueByStation[row.station] = row._count._all;
  }
  return queueByStation;
}

export async function findActiveHappyHours(
  prisma: PrismaService,
  restaurantId: string,
  branchId: string,
) {
  const happyHours = await prisma.discountRule.findMany({
    where: {
      restaurantId,
      branchId,
      isHappyHour: true,
      active: true,
    },
  });

  return happyHours.filter((d) => {
    if (!d.startTime || !d.endTime) return false;
    const days = JSON.parse(d.daysOfWeekJson || '[]') as number[];
    return isHappyHourActive({ daysOfWeek: days, startTime: d.startTime, endTime: d.endTime });
  });
}
