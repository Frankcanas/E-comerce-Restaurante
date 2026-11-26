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
  Post,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { loginSchema, pinLoginSchema, type UserRole } from '@gastro-qr/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentStaff, ROLES_KEY, type StaffJwtPayload } from '../../common/auth.decorators';

const getJwtSecret = () =>
  process.env.JWT_SECRET || 'gastro_qr_dev_jwt_secret_key_change_in_prod_32';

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
      const decoded = jwt.verify(token, getJwtSecret()) as StaffJwtPayload;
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
    const token = jwt.sign(payload, getJwtSecret(), { expiresIn: '12h' });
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
  async login(@Body() body: unknown) {
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.authService.loginWithEmail(parsed.data.email, parsed.data.password);
  }

  @Post('pin-login')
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
}

@Module({
  controllers: [AuthController],
  providers: [AuthService, StaffAuthGuard],
  exports: [AuthService, StaffAuthGuard],
})
export class AuthModule {}
