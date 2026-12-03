import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import crypto from 'node:crypto';
import os from 'node:os';
import QRCode from 'qrcode';
import {
  canTransitionTable,
  PUBLIC_TABLE_COLOR_MAP,
  type TableShape,
  type TableStatus,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeGateway } from '../realtime/realtime.module';
import { AuditService } from '../audit/audit.module';
import { generateFourDigitPin } from '../../common/crypto.util';

@Injectable()
export class TablesService implements OnModuleInit, OnModuleDestroy {
  private reservationSyncTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeGateway,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.reservationSyncTimer = setInterval(() => {
      void this.syncAllBranchesReservationWindows();
    }, 60_000);
    this.reservationSyncTimer.unref();
  }

  onModuleDestroy() {
    if (this.reservationSyncTimer) {
      clearInterval(this.reservationSyncTimer);
      this.reservationSyncTimer = null;
    }
  }

  private async syncAllBranchesReservationWindows() {
    try {
      const branches = await this.prisma.branch.findMany({
        select: { id: true, restaurantId: true },
      });
      for (const b of branches) {
        await this.syncReservationWindows(b.restaurantId, b.id);
      }
    } catch {
      // Silencioso durante apagado o pruebas
    }
  }

  /**
   * Expira reservas vencidas (no-show) y activa reservas próximas automáticamente al consultar salón.
   */
  async syncReservationWindows(restaurantId: string, branchId: string) {
    const branch = await this.prisma.branch.findUnique({ where: { id: branchId } });
    const windowMin = branch?.reservationWindowMin ?? 60;
    const now = new Date();
    const windowThreshold = new Date(now.getTime() + windowMin * 60 * 1000);

    // 1. Marcar no-show si superó expiresAt
    const expired = await this.prisma.reservation.findMany({
      where: { restaurantId, branchId, status: 'CONFIRMED', expiresAt: { lt: now } },
    });
    for (const res of expired) {
      await this.prisma.reservation.update({
        where: { id: res.id },
        data: { status: 'NO_SHOW' },
      });
      const released = await this.prisma.table.updateMany({
        where: { id: res.tableId, status: 'RESERVED' },
        data: { status: 'AVAILABLE' },
      });
      if (released.count > 0) {
        this.realtime.emitTableStatus(restaurantId, branchId, {
          tableId: res.tableId,
          status: 'AVAILABLE',
          publicColor: 'GREEN',
          publicLabel: 'Libre',
        });
      }
    }

    // 2. Bloquear mesas disponibles que entran en ventana de reserva
    const upcoming = await this.prisma.reservation.findMany({
      where: {
        restaurantId,
        branchId,
        status: 'CONFIRMED',
        reservedFor: { lte: windowThreshold },
        expiresAt: { gte: now },
      },
    });
    for (const res of upcoming) {
      const reserved = await this.prisma.table.updateMany({
        where: { id: res.tableId, status: 'AVAILABLE' },
        data: { status: 'RESERVED' },
      });
      if (reserved.count > 0) {
        this.realtime.emitTableStatus(restaurantId, branchId, {
          tableId: res.tableId,
          status: 'RESERVED',
          publicColor: 'YELLOW',
          publicLabel: 'Reservada',
        });
      }
    }
  }

  async listStaffTables(restaurantId: string, branchId: string) {
    await this.syncReservationWindows(restaurantId, branchId);
    const tables = await this.prisma.table.findMany({
      where: { restaurantId, branchId, active: true },
      include: {
        sessions: {
          where: { status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
          orderBy: { openedAt: 'desc' },
          include: {
            _count: {
              select: {
                items: { where: { status: { not: 'CANCELLED' } } },
                payments: { where: { status: 'APPROVED' } },
              },
            },
          },
        },
        reservations: {
          where: { status: 'CONFIRMED' },
          orderBy: { reservedFor: 'asc' },
          take: 1,
        },
      },
      orderBy: { number: 'asc' },
    });
    return tables;
  }

  async getPublicSalonMap(restaurantId: string, branchId: string) {
    await this.syncReservationWindows(restaurantId, branchId);
    const [branch, tables] = await Promise.all([
      this.prisma.branch.findUnique({
        where: { id: branchId },
        include: { restaurant: true },
      }),
      this.prisma.table.findMany({
        where: { restaurantId, branchId, active: true },
        orderBy: { number: 'asc' },
      }),
    ]);

    return {
      restaurant: branch?.restaurant
        ? { id: branch.restaurant.id, name: branch.restaurant.name }
        : null,
      branch: branch ? { id: branch.id, name: branch.name, address: branch.address } : null,
      tables: tables.map((t) => {
        const status = t.status as TableStatus;
        const pub = PUBLIC_TABLE_COLOR_MAP[status] ?? { color: 'RED', label: 'No disponible' };
        return {
          id: t.id,
          codeToken: t.codeToken,
          number: t.number,
          zone: t.zone,
          shape: t.shape,
          capacity: t.capacity,
          posX: t.posX,
          posY: t.posY,
          rotationY: t.rotationY,
          status,
          publicColor: pub.color,
          publicLabel: pub.label,
        };
      }),
    };
  }

  async createTable(
    restaurantId: string,
    branchId: string,
    input: {
      number: string;
      zone: string;
      shape: TableShape;
      capacity: number;
      posX: number;
      posY: number;
      rotationY: number;
    },
  ) {
    const codeToken = `mesa-${input.number.toLowerCase().replace(/[^a-z0-9]/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
    const table = await this.prisma.table.create({
      data: {
        restaurantId,
        branchId,
        codeToken,
        number: input.number,
        zone: input.zone,
        shape: input.shape,
        capacity: input.capacity,
        posX: input.posX,
        posY: input.posY,
        rotationY: input.rotationY,
      },
    });
    this.realtime.emitLayoutUpdated(restaurantId, branchId, { tableId: table.id });
    return table;
  }

  async updateTable(
    restaurantId: string,
    branchId: string,
    tableId: string,
    input: Partial<{
      number: string;
      zone: string;
      shape: TableShape;
      capacity: number;
      posX: number;
      posY: number;
      rotationY: number;
      status: TableStatus;
    }>,
  ) {
    const current = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId, branchId },
    });
    if (!current) throw new NotFoundException('Mesa no encontrada.');

    if (input.status && !canTransitionTable(current.status as TableStatus, input.status)) {
      throw new BadRequestException(
        `Transición de mesa inválida: ${current.status} -> ${input.status}`,
      );
    }

    const updated = await this.prisma.table.update({
      where: { id: tableId },
      data: {
        ...(input.number !== undefined ? { number: input.number } : {}),
        ...(input.zone !== undefined ? { zone: input.zone } : {}),
        ...(input.shape !== undefined ? { shape: input.shape } : {}),
        ...(input.capacity !== undefined ? { capacity: input.capacity } : {}),
        ...(input.posX !== undefined ? { posX: input.posX } : {}),
        ...(input.posY !== undefined ? { posY: input.posY } : {}),
        ...(input.rotationY !== undefined ? { rotationY: input.rotationY } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.status === 'AVAILABLE' && current.status === 'MERGED'
          ? { mergedIntoTableId: null }
          : {}),
      },
    });

    if (input.status) {
      const pub = PUBLIC_TABLE_COLOR_MAP[updated.status as TableStatus];
      this.realtime.emitTableStatus(restaurantId, branchId, {
        tableId: updated.id,
        status: updated.status,
        publicColor: pub?.color ?? 'RED',
        publicLabel: pub?.label ?? 'No disponible',
      });
    } else {
      this.realtime.emitLayoutUpdated(restaurantId, branchId, { tableId: updated.id });
    }
    return updated;
  }

  async deleteTable(restaurantId: string, branchId: string, tableId: string) {
    const current = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId, branchId },
    });
    if (!current) throw new NotFoundException('Mesa no encontrada.');
    if (current.status === 'OCCUPIED' || current.status === 'PAYMENT_PENDING') {
      throw new BadRequestException('No se puede eliminar una mesa con sesión activa.');
    }
    const updated = await this.prisma.table.update({
      where: { id: tableId },
      data: { active: false },
    });
    this.realtime.emitLayoutUpdated(restaurantId, branchId, { tableId: updated.id });
    return { ok: true };
  }

  getNetworkInfo() {
    const nets = os.networkInterfaces();
    const lanIps: string[] = [];
    for (const ifaceList of Object.values(nets)) {
      if (!ifaceList) continue;
      for (const net of ifaceList) {
        if (net.family === 'IPv4' && !net.internal) {
          lanIps.push(net.address);
        }
      }
    }
    const preferredIp =
      lanIps.find((ip) => ip.startsWith('192.168.') || ip.startsWith('10.')) ||
      lanIps[0] ||
      'localhost';
    const port = process.env.WEB_PORT || '3000';
    return {
      lanIps,
      recommendedBaseUrl:
        process.env.PUBLIC_APP_URL && !process.env.PUBLIC_APP_URL.includes('localhost')
          ? process.env.PUBLIC_APP_URL
          : `http://${preferredIp}:${port}`,
    };
  }

  private resolveQrBaseUrl(baseUrlOverride?: string): string {
    if (baseUrlOverride && baseUrlOverride.trim().startsWith('http')) {
      return baseUrlOverride.trim().replace(/\/+$/, '');
    }
    return this.getNetworkInfo().recommendedBaseUrl;
  }

  async getQrPayload(
    restaurantId: string,
    branchId: string,
    tableId: string,
    baseUrlOverride?: string,
  ) {
    const table = await this.prisma.table.findFirst({
      where: { id: tableId, restaurantId, branchId },
    });
    if (!table) throw new NotFoundException('Mesa no encontrada.');
    const baseUrl = this.resolveQrBaseUrl(baseUrlOverride);
    const url = `${baseUrl}/m/${table.codeToken}`;
    const dataUrl = await QRCode.toDataURL(url, { width: 512, margin: 2 });
    const svg = await QRCode.toString(url, { type: 'svg', margin: 2 });
    return {
      tableId: table.id,
      number: table.number,
      zone: table.zone,
      capacity: table.capacity,
      codeToken: table.codeToken,
      url,
      pngDataUrl: dataUrl,
      svg,
    };
  }

  async getAllQrPayloads(
    restaurantId: string,
    branchId: string,
    baseUrlOverride?: string,
  ) {
    const baseUrl = this.resolveQrBaseUrl(baseUrlOverride);
    const network = this.getNetworkInfo();
    const tables = await this.prisma.table.findMany({
      where: { restaurantId, branchId, active: true },
      orderBy: { number: 'asc' },
    });

    const salonUrl = `${baseUrl}/salon`;
    const salonPngDataUrl = await QRCode.toDataURL(salonUrl, { width: 512, margin: 2 });

    const tableQrs = await Promise.all(
      tables.map(async (t) => {
        const url = `${baseUrl}/m/${t.codeToken}`;
        const pngDataUrl = await QRCode.toDataURL(url, { width: 420, margin: 2 });
        return {
          tableId: t.id,
          number: t.number,
          zone: t.zone,
          capacity: t.capacity,
          status: t.status,
          codeToken: t.codeToken,
          url,
          pngDataUrl,
        };
      }),
    );

    return {
      baseUrl,
      network,
      salonEntryQr: {
        title: 'Entrada / Salón 3D y Reservas',
        url: salonUrl,
        pngDataUrl: salonPngDataUrl,
      },
      tables: tableQrs,
    };
  }

  async mergeTables(
    restaurantId: string,
    branchId: string,
    masterTableId: string,
    childTableIds: string[],
    actorUserId: string,
    actorRole: string,
  ) {
    const master = await this.prisma.table.findFirst({
      where: { id: masterTableId, restaurantId, branchId, active: true },
    });
    if (!master) throw new NotFoundException('Mesa maestra no encontrada.');
    if (master.status !== 'AVAILABLE' && master.status !== 'OCCUPIED') {
      throw new BadRequestException('La mesa maestra debe estar libre u ocupada.');
    }

    const children = await this.prisma.table.findMany({
      where: { id: { in: childTableIds }, restaurantId, branchId, active: true },
    });
    if (children.length !== childTableIds.length) {
      throw new BadRequestException('Una o más mesas secundarias no existen.');
    }
    for (const child of children) {
      if (child.id === master.id) {
        throw new BadRequestException('No puedes unir una mesa consigo misma.');
      }
      if (child.status !== 'AVAILABLE') {
        throw new BadRequestException(`La mesa ${child.number} debe estar libre para unirse.`);
      }
    }

    await this.prisma.table.updateMany({
      where: { id: { in: childTableIds } },
      data: { status: 'MERGED', mergedIntoTableId: master.id },
    });

    await this.audit.record({
      restaurantId,
      branchId,
      actorUserId,
      actorRole,
      action: 'TABLES_MERGED',
      entityType: 'Table',
      entityId: master.id,
      metadata: { childTableIds },
    });

    for (const childId of childTableIds) {
      this.realtime.emitTableStatus(restaurantId, branchId, {
        tableId: childId,
        status: 'MERGED',
        publicColor: 'RED',
        publicLabel: 'Ocupada',
      });
    }

    return { ok: true, masterTableId, childTableIds };
  }

  async createReservation(
    restaurantId: string,
    branchId: string,
    input: {
      tableId: string;
      customerName: string;
      customerPhone: string;
      partySize: number;
      reservedFor: string;
      notes?: string;
    },
  ) {
    const table = await this.prisma.table.findFirst({
      where: { id: input.tableId, restaurantId, branchId, active: true },
    });
    if (!table) throw new NotFoundException('Mesa no encontrada.');
    if (input.partySize > table.capacity) {
      throw new BadRequestException(
        `La mesa ${table.number} tiene capacidad máxima para ${table.capacity} personas.`,
      );
    }

    const branch = await this.prisma.branch.findUnique({ where: { id: branchId } });
    const windowMin = branch?.reservationWindowMin ?? 60;
    const graceMin = branch?.reservationGraceMin ?? 15;
    const reservedForDate = new Date(input.reservedFor);
    if (Number.isNaN(reservedForDate.getTime())) {
      throw new BadRequestException('Fecha de reserva inválida.');
    }
    if (reservedForDate.getTime() < Date.now() - 5 * 60 * 1000) {
      throw new BadRequestException('No puedes crear una reserva en el pasado.');
    }

    const conflictStart = new Date(reservedForDate.getTime() - (windowMin + graceMin) * 60 * 1000);
    const conflictEnd = new Date(reservedForDate.getTime() + (windowMin + graceMin) * 60 * 1000);
    const overlapping = await this.prisma.reservation.findFirst({
      where: {
        tableId: table.id,
        status: 'CONFIRMED',
        reservedFor: { gte: conflictStart, lte: conflictEnd },
      },
    });
    if (overlapping) {
      throw new BadRequestException(
        `La mesa ${table.number} ya tiene otra reserva confirmada cerca de ese horario.`,
      );
    }

    const expiresAt = new Date(reservedForDate.getTime() + graceMin * 60 * 1000);

    const reservation = await this.prisma.reservation.create({
      data: {
        restaurantId,
        branchId,
        tableId: table.id,
        customerName: input.customerName,
        customerPhone: input.customerPhone,
        partySize: input.partySize,
        reservedFor: reservedForDate,
        expiresAt,
        notes: input.notes,
      },
    });

    await this.syncReservationWindows(restaurantId, branchId);
    const refreshed = await this.prisma.table.findUnique({ where: { id: table.id } });
    if (refreshed) {
      const pub = PUBLIC_TABLE_COLOR_MAP[refreshed.status as TableStatus];
      this.realtime.emitTableStatus(restaurantId, branchId, {
        tableId: refreshed.id,
        status: refreshed.status,
        publicColor: pub.color,
        publicLabel: pub.label,
      });
    }
    return reservation;
  }

  async listReservations(restaurantId: string, branchId: string) {
    await this.syncReservationWindows(restaurantId, branchId);
    return this.prisma.reservation.findMany({
      where: { restaurantId, branchId },
      include: { table: true },
      orderBy: { reservedFor: 'asc' },
    });
  }

  async updateReservationStatus(
    restaurantId: string,
    branchId: string,
    reservationId: string,
    action: 'CHECK_IN' | 'CANCEL' | 'NO_SHOW',
    actorUserId: string,
  ) {
    const reservation = await this.prisma.reservation.findFirst({
      where: { id: reservationId, restaurantId, branchId },
    });
    if (!reservation) throw new NotFoundException('Reserva no encontrada.');
    if (reservation.status !== 'CONFIRMED') {
      throw new BadRequestException(
        `La reserva ya se encuentra en estado ${reservation.status}.`,
      );
    }

    if (action === 'CANCEL' || action === 'NO_SHOW') {
      const nextStatus = action === 'CANCEL' ? 'CANCELLED' : 'NO_SHOW';
      await this.prisma.reservation.update({
        where: { id: reservation.id },
        data: { status: nextStatus },
      });
      await this.prisma.table.updateMany({
        where: { id: reservation.tableId, status: 'RESERVED' },
        data: { status: 'AVAILABLE' },
      });
      this.realtime.emitTableStatus(restaurantId, branchId, {
        tableId: reservation.tableId,
        status: 'AVAILABLE',
        publicColor: 'GREEN',
        publicLabel: 'Libre',
      });
      return { ok: true, status: nextStatus };
    }

    const existingOpen = await this.prisma.tableSession.findFirst({
      where: { tableId: reservation.tableId, status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
    });
    if (existingOpen) {
      throw new BadRequestException('La mesa ya tiene una sesión abierta en curso.');
    }

    // CHECK_IN abre sesión en la mesa
    const visitPin = generateFourDigitPin();
    const [updatedRes, session] = await this.prisma.$transaction([
      this.prisma.reservation.update({
        where: { id: reservation.id },
        data: { status: 'CHECKED_IN' },
      }),
      this.prisma.tableSession.create({
        data: {
          restaurantId,
          branchId,
          tableId: reservation.tableId,
          visitPin,
          requirePinApproval: true,
          pinApproved: true,
          openedByUserId: actorUserId,
        },
      }),
      this.prisma.table.update({
        where: { id: reservation.tableId },
        data: { status: 'OCCUPIED' },
      }),
    ]);

    this.realtime.emitTableStatus(restaurantId, branchId, {
      tableId: reservation.tableId,
      status: 'OCCUPIED',
      publicColor: 'RED',
      publicLabel: 'Ocupada',
    });

    return { ok: true, reservation: updatedRes, session };
  }
}
