import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CacheStoreService } from '../modules/realtime/cache-store.service';

export const RATE_LIMIT_KEY = 'rate_limit_config';

export interface RateLimitConfig {
  limit: number;
  windowSeconds: number;
  scope: string;
}

export const RateLimit = (scope: string, limit: number, windowSeconds: number) =>
  SetMetadata(RATE_LIMIT_KEY, { scope, limit, windowSeconds } satisfies RateLimitConfig);

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly cache: CacheStoreService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const cfg = this.reflector.getAllAndOverride<RateLimitConfig | undefined>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!cfg) return true;

    const req = context.switchToHttp().getRequest();
    const ip =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';

    const key = `rl:${cfg.scope}:${ip}`;
    const count = await this.cache.incrWithTtl(key, cfg.windowSeconds);
    if (count > cfg.limit) {
      throw new HttpException(
        'Demasiadas solicitudes en poco tiempo. Espera unos segundos e intenta de nuevo.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
