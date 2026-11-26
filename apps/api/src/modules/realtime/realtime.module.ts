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
import { SOCKET_EVENTS, socketRoomFor } from '@gastro-qr/shared';
import { CacheStoreService } from './cache-store.service';

export { CacheStoreService, type CartItemEntry, type SessionCartState } from './cache-store.service';

@WebSocketGateway({
  cors: {
    origin: true,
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
    },
  ) {
    if (!payload?.restaurantId || !payload?.branchId) return { ok: false };

    let room = '';
    if (payload.channel === 'reception') {
      room = socketRoomFor.reception(payload.restaurantId, payload.branchId);
    } else if (payload.channel === 'kds') {
      room = socketRoomFor.kds(payload.restaurantId, payload.branchId, payload.station ?? 'ALL');
    } else if (payload.channel === 'waiters') {
      room = socketRoomFor.waiters(payload.restaurantId, payload.branchId);
    } else if (payload.channel === 'public_map') {
      room = socketRoomFor.publicMap(payload.restaurantId, payload.branchId);
    } else if (payload.channel === 'session' && payload.sessionId) {
      room = socketRoomFor.session(payload.sessionId);
    }

    if (room) {
      void client.join(room);
      return { ok: true, room };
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
  providers: [CacheStoreService, RealtimeGateway],
  exports: [CacheStoreService, RealtimeGateway],
})
export class RealtimeModule {}
