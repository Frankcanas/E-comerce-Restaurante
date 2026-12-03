import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  createStaffUserSchema,
  loginSchema,
  pinLoginSchema,
  updateStaffUserSchema,
  type UserRole,
} from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentStaff, ROLES_KEY, Roles, type StaffJwtPayload } from '../../common/auth.decorators';
import { getStaffJwtSecret } from '../../common/crypto.util';
import { RateLimit, RateLimitGuard } from '../../common/rate-limit.guard';

@Injectable()
export class StaffAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const authHeader: string | undefined = req.headers.authorization;
    const cookieToken: string | undefined = req.cookies?.gastro_staff_token;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : cookieToken;

    if (!token) {
      throw new UnauthorizedException('Autenticación de personal requerida.');
    }

    try {
      const decoded = jwt.verify(token, getStaffJwtSecret()) as StaffJwtPayload;
      req.staffUser = decoded;
    } catch {
      throw new UnauthorizedException('Token inválido o expirado.');
    }

    const requiredRoles = this.reflector.getAllAndOverride<UserRole[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    // RECEPTION actúa como administrador operativo del restaurante cuando el endpoint permite ADMIN/RECEPTION
    if (requiredRoles && requiredRoles.length > 0 && !requiredRoles.includes(req.staffUser.role)) {
      throw new ForbiddenException('Tu rol no tiene permiso para ejecutar esta acción.');
    }

    return true;
  }
}

@Injectable()
export class AuthService {
  constructor(private readonly prisma: PrismaService) {}

  async loginWithEmail(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user || !user.active) {
      throw new UnauthorizedException('Credenciales incorrectas.');
    }
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Credenciales incorrectas.');
    }
    return this.buildAuthResponse(user);
  }

  async loginWithQuickPin(restaurantId: string, branchId: string, pin: string) {
    const users = await this.prisma.user.findMany({
      where: { restaurantId, branchId, active: true, quickPinHash: { not: null } },
    });
    for (const user of users) {
      if (user.quickPinHash && (await bcrypt.compare(pin, user.quickPinHash))) {
        return this.buildAuthResponse(user);
      }
    }
    throw new UnauthorizedException('PIN de empleado inválido.');
  }

  async listStaffUsers(restaurantId: string, branchId: string) {
    return this.prisma.user.findMany({
      where: { restaurantId, branchId },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        createdAt: true,
        quickPinHash: true,
      },
      orderBy: { createdAt: 'asc' },
    }).then((rows) =>
      rows.map(({ quickPinHash, ...rest }) => ({
        ...rest,
        hasQuickPin: Boolean(quickPinHash),
      })),
    );
  }

  async createStaffUser(
    actor: StaffJwtPayload,
    input: {
      name: string;
      email: string;
      role: 'RECEPTION' | 'KDS' | 'WAITER' | 'ADMIN';
      password: string;
      quickPin?: string;
    },
  ) {
    if (actor.role !== 'ADMIN' && input.role === 'ADMIN') {
      throw new ForbiddenException('Solo un Administrador puede crear cuentas ADMIN.');
    }
    const cleanEmail = input.email.trim().toLowerCase();
    const exists = await this.prisma.user.findUnique({ where: { email: cleanEmail } });
    if (exists) {
      throw new BadRequestException('Ya existe un empleado con ese correo.');
    }
    const passwordHash = await bcrypt.hash(input.password, 10);
    const quickPinHash = input.quickPin ? await bcrypt.hash(input.quickPin, 8) : null;
    const created = await this.prisma.user.create({
      data: {
        restaurantId: actor.restaurantId,
        branchId: actor.branchId,
        name: input.name.trim(),
        email: cleanEmail,
        role: input.role,
        passwordHash,
        quickPinHash,
        active: true,
      },
      select: { id: true, name: true, email: true, role: true, active: true, createdAt: true },
    });
    return { ...created, hasQuickPin: Boolean(quickPinHash) };
  }

  async updateStaffUser(
    actor: StaffJwtPayload,
    userId: string,
    input: {
      name?: string;
      role?: 'RECEPTION' | 'KDS' | 'WAITER' | 'ADMIN';
      active?: boolean;
      password?: string;
      quickPin?: string | null;
    },
  ) {
    const target = await this.prisma.user.findFirst({
      where: { id: userId, restaurantId: actor.restaurantId, branchId: actor.branchId },
    });
    if (!target) throw new NotFoundException('Empleado no encontrado.');
    if (actor.role !== 'ADMIN' && (target.role === 'ADMIN' || input.role === 'ADMIN')) {
      throw new ForbiddenException('Solo un Administrador puede modificar usuarios ADMIN.');
    }
    if (target.id === actor.sub && input.active === false) {
      throw new BadRequestException('No puedes desactivar tu propio usuario.');
    }

    const passwordHash = input.password ? await bcrypt.hash(input.password, 10) : undefined;
    const quickPinHash =
      input.quickPin === undefined
        ? undefined
        : input.quickPin === null
          ? null
          : await bcrypt.hash(input.quickPin, 8);

    const updated = await this.prisma.user.update({
      where: { id: target.id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.role !== undefined ? { role: input.role } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(passwordHash !== undefined ? { passwordHash } : {}),
        ...(quickPinHash !== undefined ? { quickPinHash } : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        active: true,
        createdAt: true,
        quickPinHash: true,
      },
    });
    const { quickPinHash: qp, ...rest } = updated;
    return { ...rest, hasQuickPin: Boolean(qp) };
  }

  private buildAuthResponse(user: {
    id: string;
    restaurantId: string;
    branchId: string;
    role: string;
    name: string;
    email: string;
  }) {
    const payload: StaffJwtPayload = {
      sub: user.id,
      restaurantId: user.restaurantId,
      branchId: user.branchId,
      role: user.role as UserRole,
      name: user.name,
      email: user.email,
    };
    const token = jwt.sign(payload, getStaffJwtSecret(), { expiresIn: '12h' });
    return {
      accessToken: token,
      user: {
        id: user.id,
        restaurantId: user.restaurantId,
        branchId: user.branchId,
        role: user.role,
        name: user.name,
        email: user.email,
      },
    };
  }
}

@Controller('api/auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  @UseGuards(RateLimitGuard)
  @RateLimit('auth_login', 15, 60)
  async login(@Body() body: unknown) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.authService.loginWithEmail(parsed.data.email, parsed.data.password);
  }

  @Post('pin-login')
  @UseGuards(RateLimitGuard)
  @RateLimit('auth_pin_login', 15, 60)
  async pinLogin(@Body() body: unknown) {
    const parsed = pinLoginSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.authService.loginWithQuickPin(
      parsed.data.restaurantId,
      parsed.data.branchId,
      parsed.data.pin,
    );
  }

  @Get('me')
  @UseGuards(StaffAuthGuard)
  me(@CurrentStaff() user: StaffJwtPayload) {
    return { user };
  }

  @Get('users')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  listUsers(@CurrentStaff() user: StaffJwtPayload) {
    return this.authService.listStaffUsers(user.restaurantId, user.branchId);
  }

  @Post('users')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  createUser(@CurrentStaff() user: StaffJwtPayload, @Body() body: unknown) {
    const parsed = createStaffUserSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.authService.createStaffUser(user, parsed.data);
  }

  @Patch('users/:id')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  updateUser(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = updateStaffUserSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.authService.updateStaffUser(user, id, parsed.data);
  }
}

@Module({
  controllers: [AuthController],
  providers: [AuthService, StaffAuthGuard],
  exports: [AuthService, StaffAuthGuard],
})
export class AuthModule {}
