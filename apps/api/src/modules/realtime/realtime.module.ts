import { Global, Logger, Module } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import jwt from 'jsonwebtoken';
import { SOCKET_EVENTS, socketRoomFor } from '@gastro-qr/shared';
import { CacheStoreService } from './cache-store.service';
import type { GuestSessionJwtPayload, StaffJwtPayload } from '../../common/auth.decorators';
import { getGuestJwtSecret, getStaffJwtSecret, isAllowedCorsOrigin } from '../../common/crypto.util';
import { RateLimitGuard } from '../../common/rate-limit.guard';

export { CacheStoreService, type CartItemEntry, type SessionCartState } from './cache-store.service';

@WebSocketGateway({
  cors: {
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      callback(null, isAllowedCorsOrigin(origin));
    },
    credentials: true,
  },
  transports: ['websocket', 'polling'],
})
export class RealtimeGateway implements OnGatewayInit, OnGatewayConnection {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server!: Server;

  async afterInit(server: Server) {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      this.logger.log('Socket.IO ejecutándose con adaptador local en memoria.');
      return;
    }

    try {
      const pubClient = new Redis(redisUrl, { lazyConnect: true });
      const subClient = pubClient.duplicate();
      await Promise.all([pubClient.connect(), subClient.connect()]);
      server.adapter(createAdapter(pubClient, subClient));
      this.logger.log('Socket.IO Redis Adapter inicializado correctamente.');
    } catch (err) {
      this.logger.warn(`Socket.IO Redis Adapter omitido (${String(err)}), usando adaptador local.`);
    }
  }

  handleConnection(client: Socket) {
    client.emit('connection:ack', { connectedAt: new Date().toISOString() });
  }

  @SubscribeMessage('room:join')
  handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: {
      restaurantId: string;
      branchId: string;
      channel: 'reception' | 'kds' | 'waiters' | 'public_map' | 'session';
      station?: string;
      sessionId?: string;
      token?: string;
    },
  ) {
    if (!payload?.restaurantId || !payload?.branchId) return { ok: false };

    if (payload.channel === 'public_map') {
      const room = socketRoomFor.publicMap(payload.restaurantId, payload.branchId);
      void client.join(room);
      return { ok: true, room };
    }

    const authToken =
      payload.token ||
      (typeof client.handshake.auth?.token === 'string' ? client.handshake.auth.token : undefined);

    if (!authToken) {
      return { ok: false, error: 'Autenticación requerida para esta sala.' };
    }

    let staff: StaffJwtPayload | null = null;
    try {
      staff = jwt.verify(authToken, getStaffJwtSecret()) as StaffJwtPayload;
    } catch {
      staff = null;
    }

    if (
      payload.channel === 'reception' ||
      payload.channel === 'kds' ||
      payload.channel === 'waiters'
    ) {
      if (
        !staff ||
        staff.restaurantId !== payload.restaurantId ||
        staff.branchId !== payload.branchId
      ) {
        return { ok: false, error: 'Token de personal inválido.' };
      }
      if (payload.channel === 'reception' && staff.role !== 'ADMIN' && staff.role !== 'RECEPTION') {
        return { ok: false, error: 'Rol no autorizado para Recepción.' };
      }
      if (
        payload.channel === 'kds' &&
        staff.role !== 'ADMIN' &&
        staff.role !== 'RECEPTION' &&
        staff.role !== 'KDS'
      ) {
        return { ok: false, error: 'Rol no autorizado para KDS.' };
      }
      if (
        payload.channel === 'waiters' &&
        staff.role !== 'ADMIN' &&
        staff.role !== 'RECEPTION' &&
        staff.role !== 'WAITER'
      ) {
        return { ok: false, error: 'Rol no autorizado para Meseros.' };
      }

      const room =
        payload.channel === 'reception'
          ? socketRoomFor.reception(payload.restaurantId, payload.branchId)
          : payload.channel === 'kds'
            ? socketRoomFor.kds(payload.restaurantId, payload.branchId, payload.station ?? 'ALL')
            : socketRoomFor.waiters(payload.restaurantId, payload.branchId);

      void client.join(room);
      return { ok: true, room };
    }

    if (payload.channel === 'session' && payload.sessionId) {
      if (staff && staff.restaurantId === payload.restaurantId && staff.branchId === payload.branchId) {
        const room = socketRoomFor.session(payload.sessionId);
        void client.join(room);
        return { ok: true, room };
      }
      try {
        const guest = jwt.verify(authToken, getGuestJwtSecret()) as GuestSessionJwtPayload;
        if (guest.sessionId !== payload.sessionId) {
          return { ok: false, error: 'Sesión no autorizada.' };
        }
        const room = socketRoomFor.session(payload.sessionId);
        void client.join(room);
        return { ok: true, room };
      } catch {
        return { ok: false, error: 'Token de sesión inválido.' };
      }
    }

    return { ok: false };
  }

  emitToRoom(room: string, event: string, data: unknown) {
    if (!this.server) return;
    this.server.to(room).emit(event, data);
  }

  emitTableStatus(restaurantId: string, branchId: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.TABLE_STATUS_CHANGED, payload);
    this.emitToRoom(socketRoomFor.waiters(restaurantId, branchId), SOCKET_EVENTS.TABLE_STATUS_CHANGED, payload);
    this.emitToRoom(socketRoomFor.publicMap(restaurantId, branchId), SOCKET_EVENTS.TABLE_STATUS_CHANGED, payload);
  }

  emitLayoutUpdated(restaurantId: string, branchId: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, payload);
    this.emitToRoom(socketRoomFor.publicMap(restaurantId, branchId), SOCKET_EVENTS.TABLE_LAYOUT_UPDATED, payload);
  }

  emitCartUpdated(sessionId: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.session(sessionId), SOCKET_EVENTS.CART_UPDATED, payload);
  }

  emitOrderRoundCreated(restaurantId: string, branchId: string, sessionId: string, stations: string[], payload: unknown) {
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.ORDER_ROUND_CREATED, payload);
    this.emitToRoom(socketRoomFor.session(sessionId), SOCKET_EVENTS.ORDER_ROUND_CREATED, payload);
    this.emitToRoom(socketRoomFor.kds(restaurantId, branchId, 'ALL'), SOCKET_EVENTS.ORDER_ROUND_CREATED, payload);
    for (const st of stations) {
      this.emitToRoom(socketRoomFor.kds(restaurantId, branchId, st), SOCKET_EVENTS.ORDER_ROUND_CREATED, payload);
    }
  }

  emitOrderItemStatus(restaurantId: string, branchId: string, sessionId: string, station: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, payload);
    this.emitToRoom(socketRoomFor.waiters(restaurantId, branchId), SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, payload);
    this.emitToRoom(socketRoomFor.session(sessionId), SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, payload);
    this.emitToRoom(socketRoomFor.kds(restaurantId, branchId, 'ALL'), SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, payload);
    this.emitToRoom(socketRoomFor.kds(restaurantId, branchId, station), SOCKET_EVENTS.ORDER_ITEM_STATUS_CHANGED, payload);
  }

  emitAssistance(restaurantId: string, branchId: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.waiters(restaurantId, branchId), SOCKET_EVENTS.WAITER_ASSISTANCE_REQUESTED, payload);
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.WAITER_ASSISTANCE_REQUESTED, payload);
  }

  emitMenuAvailability(restaurantId: string, branchId: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.publicMap(restaurantId, branchId), SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, payload);
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, payload);
    this.server?.emit(SOCKET_EVENTS.MENU_AVAILABILITY_CHANGED, payload);
  }

  emitPaymentUpdated(restaurantId: string, branchId: string, sessionId: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.session(sessionId), SOCKET_EVENTS.PAYMENT_UPDATED, payload);
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.PAYMENT_UPDATED, payload);
    this.emitToRoom(socketRoomFor.waiters(restaurantId, branchId), SOCKET_EVENTS.PAYMENT_UPDATED, payload);
  }

  emitInvoiceUpdated(restaurantId: string, branchId: string, sessionId: string, payload: unknown) {
    this.emitToRoom(socketRoomFor.session(sessionId), SOCKET_EVENTS.INVOICE_UPDATED, payload);
    this.emitToRoom(socketRoomFor.reception(restaurantId, branchId), SOCKET_EVENTS.INVOICE_UPDATED, payload);
  }
}

@Global()
@Module({
  providers: [CacheStoreService, RealtimeGateway, RateLimitGuard],
  exports: [CacheStoreService, RealtimeGateway, RateLimitGuard],
})
export class RealtimeModule {}
