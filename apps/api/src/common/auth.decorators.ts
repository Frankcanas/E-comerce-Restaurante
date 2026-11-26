import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { UserRole } from '@gastro-qr/shared';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: UserRole[]) => SetMetadata(ROLES_KEY, roles);

export interface StaffJwtPayload {
  sub: string;
  restaurantId: string;
  branchId: string;
  role: UserRole;
  name: string;
  email: string;
}

export interface GuestSessionJwtPayload {
  sessionId: string;
  tableId: string;
  restaurantId: string;
  branchId: string;
  alias: string;
  deviceId: string;
}

export const CurrentStaff = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): StaffJwtPayload => {
    const req = ctx.switchToHttp().getRequest();
    return req.staffUser;
  },
);

export const CurrentGuest = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): GuestSessionJwtPayload => {
    const req = ctx.switchToHttp().getRequest();
    return req.guestSession;
  },
);
