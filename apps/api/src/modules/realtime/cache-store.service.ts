import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Redis from 'ioredis';

export interface CartItemEntry {
  cartItemId: string;
  menuItemId: string;
  itemName: string;
  participantAlias: string;
  quantity: number;
  unitPriceCop: number;
  modifiersTotalCop: number;
  modifiers: Array<{ groupName: string; optionName: string; extraPriceCop: number }>;
  notes?: string;
}

export interface SessionCartState {
  version: number;
  items: CartItemEntry[];
}

export interface AssistanceRequestEntry {
  id: string;
  sessionId: string;
  tableId: string;
  tableNumber: string;
  zone: string;
  type: string;
  alias: string;
  createdAt: string;
}

/**
 * Almacén unificado para caché, carritos colaborativos y cooldowns anti-spam.
 * Usa Redis cuando REDIS_URL está configurado y memoria local para ejecución cero-dependencias.
 */
@Injectable()
export class CacheStoreService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CacheStoreService.name);
  private redis: Redis | null = null;
  private readonly memoryKv = new Map<string, { value: string; expiresAt?: number }>();

  async onModuleInit() {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) {
      this.logger.log('REDIS_URL no configurado: usando CacheStore en memoria local.');
      return;
    }

    try {
      const client = new Redis(redisUrl, {
        maxRetriesPerRequest: 2,
        lazyConnect: true,
        retryStrategy: (times) => (times > 3 ? null : Math.min(times * 200, 1000)),
      });
      await client.connect();
      this.redis = client;
      this.logger.log('Conectado a Redis para caché, carritos y sesiones.');
    } catch (err) {
      this.logger.warn(`No se pudo conectar a Redis (${String(err)}). Continuando en modo memoria local.`);
      this.redis = null;
    }
  }

  async onModuleDestroy() {
    if (this.redis) {
      await this.redis.quit();
    }
  }

  async get(key: string): Promise<string | null> {
    if (this.redis) {
      return this.redis.get(key);
    }
    const entry = this.memoryKv.get(key);
    if (!entry) return null;
    if (entry.expiresAt && Date.now() > entry.expiresAt) {
      this.memoryKv.delete(key);
      return null;
    }
    return entry.value;
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (this.redis) {
      if (ttlSeconds && ttlSeconds > 0) {
        await this.redis.set(key, value, 'EX', ttlSeconds);
      } else {
        await this.redis.set(key, value);
      }
      return;
    }
    this.memoryKv.set(key, {
      value,
      expiresAt: ttlSeconds && ttlSeconds > 0 ? Date.now() + ttlSeconds * 1000 : undefined,
    });
  }

  async del(key: string): Promise<void> {
    if (this.redis) {
      await this.redis.del(key);
      return;
    }
    this.memoryKv.delete(key);
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async setJson(key: string, val: unknown, ttlSeconds?: number): Promise<void> {
    await this.set(key, JSON.stringify(val), ttlSeconds);
  }

  async checkCooldown(key: string, cooldownSeconds: number): Promise<boolean> {
    const existing = await this.get(key);
    if (existing) return false;
    await this.set(key, '1', cooldownSeconds);
    return true;
  }

  private assistanceKey(restaurantId: string, branchId: string): string {
    return `assist-queue:${restaurantId}:${branchId}`;
  }

  async addAssistanceRequest(
    restaurantId: string,
    branchId: string,
    entry: AssistanceRequestEntry,
  ): Promise<void> {
    const key = this.assistanceKey(restaurantId, branchId);
    const list = (await this.getJson<AssistanceRequestEntry[]>(key)) ?? [];
    const next = [entry, ...list.filter((item) => item.id !== entry.id)].slice(0, 50);
    await this.setJson(key, next, 7200);
  }

  async listAssistanceRequests(
    restaurantId: string,
    branchId: string,
  ): Promise<AssistanceRequestEntry[]> {
    const key = this.assistanceKey(restaurantId, branchId);
    const list = (await this.getJson<AssistanceRequestEntry[]>(key)) ?? [];
    const cutoff = Date.now() - 2 * 3600 * 1000;
    return list.filter((item) => Date.parse(item.createdAt) >= cutoff);
  }

  async resolveAssistanceRequest(
    restaurantId: string,
    branchId: string,
    requestId: string,
  ): Promise<void> {
    const key = this.assistanceKey(restaurantId, branchId);
    const list = await this.listAssistanceRequests(restaurantId, branchId);
    const next = list.filter((item) => item.id !== requestId);
    await this.setJson(key, next, 7200);
  }

  isRedisConnected(): boolean {
    return this.redis !== null;
  }
}
