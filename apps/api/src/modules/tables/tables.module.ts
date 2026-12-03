import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  createReservationSchema,
  createTableSchema,
  mergeTablesSchema,
  updateTableLayoutSchema,
} from '@gastro-qr/shared';
import { CurrentStaff, Roles, type StaffJwtPayload } from '../../common/auth.decorators';
import { RateLimit, RateLimitGuard } from '../../common/rate-limit.guard';
import { StaffAuthGuard } from '../auth/auth.module';
import { TablesService } from './tables.service';

@Controller('api/tables')
export class TablesController {
  constructor(private readonly tablesService: TablesService) {}

  @Get('public-salon')
  getPublicSalon(
    @Query('restaurantId') restaurantId = 'rest_brasa_dorada',
    @Query('branchId') branchId = 'branch_zona_g',
  ) {
    return this.tablesService.getPublicSalonMap(restaurantId, branchId);
  }

  @Post('public-reservations')
  @UseGuards(RateLimitGuard)
  @RateLimit('public_reservations', 10, 60)
  async createPublicReservation(
    @Body() body: unknown,
    @Query('restaurantId') restaurantId = 'rest_brasa_dorada',
    @Query('branchId') branchId = 'branch_zona_g',
  ) {
    const parsed = createReservationSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.tablesService.createReservation(restaurantId, branchId, parsed.data);
  }

  @Get()
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION', 'WAITER')
  listStaffTables(@CurrentStaff() user: StaffJwtPayload) {
    return this.tablesService.listStaffTables(user.restaurantId, user.branchId);
  }

  @Post()
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  createTable(@CurrentStaff() user: StaffJwtPayload, @Body() body: unknown) {
    const parsed = createTableSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.tablesService.createTable(user.restaurantId, user.branchId, parsed.data);
  }

  @Patch(':id')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION', 'WAITER')
  updateTable(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const parsed = updateTableLayoutSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.tablesService.updateTable(user.restaurantId, user.branchId, id, parsed.data);
  }

  @Delete(':id')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  deleteTable(@CurrentStaff() user: StaffJwtPayload, @Param('id') id: string) {
    return this.tablesService.deleteTable(user.restaurantId, user.branchId, id);
  }

  @Get('qrs/all')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  getAllQrs(
    @CurrentStaff() user: StaffJwtPayload,
    @Query('baseUrl') baseUrl?: string,
  ) {
    return this.tablesService.getAllQrPayloads(user.restaurantId, user.branchId, baseUrl);
  }

  @Get(':id/qr')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  getQr(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('id') id: string,
    @Query('baseUrl') baseUrl?: string,
  ) {
    return this.tablesService.getQrPayload(user.restaurantId, user.branchId, id, baseUrl);
  }

  @Post('merge')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  mergeTables(@CurrentStaff() user: StaffJwtPayload, @Body() body: unknown) {
    const parsed = mergeTablesSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.tablesService.mergeTables(
      user.restaurantId,
      user.branchId,
      parsed.data.masterTableId,
      parsed.data.childTableIds,
      user.sub,
      user.role,
    );
  }

  @Get('reservations')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  listReservations(@CurrentStaff() user: StaffJwtPayload) {
    return this.tablesService.listReservations(user.restaurantId, user.branchId);
  }

  @Post('reservations/:id/:action')
  @UseGuards(StaffAuthGuard)
  @Roles('ADMIN', 'RECEPTION')
  updateReservation(
    @CurrentStaff() user: StaffJwtPayload,
    @Param('id') id: string,
    @Param('action') action: string,
  ) {
    const upper = action.toUpperCase();
    if (upper !== 'CHECK_IN' && upper !== 'CANCEL' && upper !== 'NO_SHOW') {
      throw new BadRequestException('Acción de reserva inválida.');
    }
    return this.tablesService.updateReservationStatus(
      user.restaurantId,
      user.branchId,
      id,
      upper,
      user.sub,
    );
  }
}

@Module({
  controllers: [TablesController],
  providers: [TablesService],
  exports: [TablesService],
})
export class TablesModule {}
