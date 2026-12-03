import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import crypto from 'node:crypto';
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
  private readonly memoryLocks = new Map<string, Promise<void>>();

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
    if (this.redis) {
      const res = await this.redis.set(key, '1', 'EX', cooldownSeconds, 'NX');
      return res === 'OK';
    }
    const existing = await this.get(key);
    if (existing) return false;
    await this.set(key, '1', cooldownSeconds);
    return true;
  }

  async incrWithTtl(key: string, windowSeconds: number): Promise<number> {
    if (this.redis) {
      const count = await this.redis.incr(key);
      if (count === 1 && windowSeconds > 0) {
        await this.redis.expire(key, windowSeconds);
      }
      return count;
    }
    const currentRaw = await this.get(key);
    const next = (currentRaw ? Number(currentRaw) || 0 : 0) + 1;
    const existing = this.memoryKv.get(key);
    const expiresAt =
      existing?.expiresAt && existing.expiresAt > Date.now()
        ? existing.expiresAt
        : Date.now() + windowSeconds * 1000;
    this.memoryKv.set(key, { value: String(next), expiresAt });
    return next;
  }

  /**
   * Ejecuta una sección crítica protegida por lock distribuido (Redis) o mutex en memoria por clave.
   */
  async withLock<T>(lockKey: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    if (this.redis) {
      const token = crypto.randomBytes(12).toString('hex');
      const fullKey = `lock:${lockKey}`;
      const deadline = Date.now() + Math.max(2000, ttlMs);
      while (Date.now() < deadline) {
        const acquired = await this.redis.set(fullKey, token, 'PX', ttlMs, 'NX');
        if (acquired === 'OK') {
          try {
            return await fn();
          } finally {
            const lua =
              'if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end';
            await this.redis.eval(lua, 1, fullKey, token).catch(() => undefined);
          }
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Tiempo de espera agotado adquiriendo lock ${lockKey}`);
    }

    const prev = this.memoryLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => gate);
    this.memoryLocks.set(lockKey, chained);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.memoryLocks.get(lockKey) === chained) {
        this.memoryLocks.delete(lockKey);
      }
    }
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
    await this.withLock(`assist:${restaurantId}:${branchId}`, 5000, async () => {
      const list = (await this.getJson<AssistanceRequestEntry[]>(key)) ?? [];
      const next = [entry, ...list.filter((item) => item.id !== entry.id)].slice(0, 50);
      await this.setJson(key, next, 7200);
    });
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
    await this.withLock(`assist:${restaurantId}:${branchId}`, 5000, async () => {
      const list = await this.listAssistanceRequests(restaurantId, branchId);
      const next = list.filter((item) => item.id !== requestId);
      await this.setJson(key, next, 7200);
    });
  }

  isRedisConnected(): boolean {
    return this.redis !== null;
  }
}
