import test from 'node:test';
import assert from 'node:assert/strict';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import cookieParser from 'cookie-parser';
import type { INestApplication } from '@nestjs/common';
import { isHappyHourActive } from '@gastro-qr/shared';
import { AppModule } from '../app.module';
import { PrismaService } from '../modules/prisma/prisma.service';

let app: INestApplication;
let baseUrl: string;

test.before(async () => {
  app = await NestFactory.create(AppModule, { logger: false });
  app.use(cookieParser());
  await app.init();
  await app.listen(0);
  const address = app.getHttpServer().address();
  const port = typeof address === 'string' ? 4000 : address.port;
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (app) {
    await app.close();
  }
});

async function apiJson(path: string, init?: RequestInit) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

test('flujo E2E completo: auth RBAC, QR doble candado, carrito optimista, ronda KDS, anulación, pago Wompi HMAC, DIAN y analítica', async () => {
  // 1. Login Admin y Reception
  const adminLogin = await apiJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@labrasadorada.co', password: 'Gastro2026!' }),
  });
  assert.equal(adminLogin.status, 201);
  assert.ok(adminLogin.data.accessToken);
  const adminToken = adminLogin.data.accessToken as string;

  const waiterLogin = await apiJson('/api/auth/pin-login', {
    method: 'POST',
    body: JSON.stringify({
      restaurantId: 'rest_brasa_dorada',
      branchId: 'branch_zona_g',
      pin: '4444',
    }),
  });
  assert.equal(waiterLogin.status, 201);
  const waiterToken = waiterLogin.data.accessToken as string;

  // 2. RBAC: Mesero no puede crear platos
  const forbiddenCreate = await apiJson('/api/menu/items', {
    method: 'POST',
    headers: { Authorization: `Bearer ${waiterToken}` },
    body: JSON.stringify({
      categoryId: 'cat_entradas',
      name: 'Plato Ilegal',
      priceCop: 10000,
    }),
  });
  assert.equal(forbiddenCreate.status, 403);

  // Limpiar sesiones previas de prueba en tbl_02 y tbl_03 para idempotencia del test
  const prisma = app.get(PrismaService);
  await prisma.tableSession.deleteMany({
    where: { tableId: { in: ['tbl_02', 'tbl_03'] }, status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
  });
  await prisma.table.updateMany({
    where: { id: { in: ['tbl_02', 'tbl_03'] } },
    data: { status: 'AVAILABLE' },
  });

  // 3. Recepción abre Mesa M2 (tbl_02) con modo PIN explícito para validar seguridad opcional
  const openRes = await apiJson('/api/sessions/staff/open/tbl_02', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ label: 'Test E2E', requirePinApproval: true }),
  });
  assert.equal(openRes.status, 201);
  const visitPin = openRes.data.visitPin as string;
  const sessionId = openRes.data.id as string;
  assert.match(visitPin, /^\d{4}$/);

  // 4. Comensal escanea QR con PIN incorrecto -> rechazado
  const wrongPin = await apiJson('/api/sessions/guest-enter', {
    method: 'POST',
    body: JSON.stringify({
      codeToken: 'mesa-02-salon',
      visitPin: visitPin === '0000' ? '9999' : '0000',
      alias: 'Mateo',
    }),
  });
  assert.equal(wrongPin.status, 401);

  // 5. Comensal entra con PIN correcto -> obtiene token efímero
  const guestEnter = await apiJson('/api/sessions/guest-enter', {
    method: 'POST',
    body: JSON.stringify({
      codeToken: 'mesa-02-salon',
      visitPin,
      alias: 'Mateo',
    }),
  });
  assert.equal(guestEnter.status, 201);
  assert.equal(guestEnter.data.validated, true);
  const guestToken = guestEnter.data.guestToken as string;

  // 6. Carrito colaborativo con concurrencia optimista
  const cartAdd1 = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: 0,
      menuItemId: 'item_empanadas',
      quantity: 2,
      participantAlias: 'Mateo',
      modifiers: [],
    }),
  });
  assert.equal(cartAdd1.status, 201);
  assert.equal(cartAdd1.data.version, 1);

  // Intento con versión obsoleta -> 409 Conflict
  const staleAdd = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: 0,
      menuItemId: 'item_mojito_lulo',
      quantity: 1,
      participantAlias: 'Sofia',
      modifiers: [],
    }),
  });
  assert.equal(staleAdd.status, 409);

  // Añadir bebida con versión correcta
  const cartAdd2 = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: 1,
      menuItemId: 'item_limonada_coco',
      quantity: 1,
      participantAlias: 'Sofia',
      modifiers: [],
    }),
  });
  assert.equal(cartAdd2.status, 201);
  assert.equal(cartAdd2.data.version, 2);

  // 7. Confirmar ronda (con idempotencia)
  const idemRound = `round-e2e-${Date.now()}`;
  const confirmRound = await apiJson('/api/orders/confirm-round', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      expectedCartVersion: 2,
      idempotencyKey: idemRound,
    }),
  });
  assert.equal(confirmRound.status, 201);
  assert.equal(confirmRound.data.round.items.length, 2);
  // 2 * 22.000 + 14.500 = 58.500 COP (menos 15% si Happy Hour está activo en hora Bogotá)
  const hhActive = isHappyHourActive({ daysOfWeek: [3, 4, 5], startTime: '16:00', endTime: '19:00' });
  const expectedDiscount = hhActive ? 8775 : 0;
  assert.equal(confirmRound.data.session.discountCop, expectedDiscount);
  assert.equal(confirmRound.data.session.totalCop, 58500 - expectedDiscount);

  // Reintento con misma idempotencyKey -> deduplicado sin duplicar cobro
  const confirmDup = await apiJson('/api/orders/confirm-round', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      expectedCartVersion: 2,
      idempotencyKey: idemRound,
    }),
  });
  assert.equal(confirmDup.status, 201);
  assert.equal(confirmDup.data.deduplicated, true);

  // Verificar que getSessionSummary entrega cronómetro y ETA por ronda e ítem al cliente
  const guestMe = await apiJson('/api/sessions/guest/me', {
    headers: { 'x-guest-session': guestToken },
  });
  assert.equal(guestMe.status, 200);
  assert.ok(guestMe.data.serverNowIso);
  assert.ok(guestMe.data.rounds[0]?.createdAt);
  assert.ok(guestMe.data.rounds[0]?.estimatedRangeLabel);
  assert.ok(guestMe.data.rounds[0]?.estimatedReadyAt);
  assert.ok(guestMe.data.items[0]?.estimatedRangeLabel);

  // 8. KDS avanza ítem a PREPARING y READY
  const firstOrderItemId = confirmRound.data.round.items[0].id as string;
  const kdsReady = await apiJson(`/api/kds/items/${firstOrderItemId}/status`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status: 'READY' }),
  });
  assert.equal(kdsReady.status, 200);
  assert.equal(kdsReady.data.status, 'READY');

  // 9. Pago digital Wompi + validación HMAC Sandbox + cierre automático y emisión DIAN
  const payInit = await apiJson('/api/payments/guest/initiate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      method: 'WOMPI_NEQUI',
      splitMode: 'FULL',
      tipPercent: 10,
      idempotencyKey: `pay-e2e-${Date.now()}`,
    }),
  });
  assert.equal(payInit.status, 201);
  assert.equal(payInit.data.transaction.status, 'VERIFYING');
  assert.ok(payInit.data.wompiCheckout.checkoutUrl.startsWith('https://checkout.wompi.co/p/?'));
  assert.ok(payInit.data.wompiCheckout.signatureIntegrity);
  const txId = payInit.data.transaction.id as string;

  // Simular webhook firmado HMAC
  const webhookRes = await apiJson(`/api/payments/sandbox/simulate-wompi/${txId}`, {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({ outcome: 'APPROVED' }),
  });
  assert.equal(webhookRes.status, 201);
  assert.equal(webhookRes.data.status, 'APPROVED');
  assert.equal(webhookRes.data.session.balanceCop, 0);
  assert.equal(webhookRes.data.session.status, 'CLOSED');

  // 10. Sesión cerrada ya no acepta consultas de invitado (401)
  const expiredGuest = await apiJson('/api/sessions/guest/me', {
    headers: { 'x-guest-session': guestToken },
  });
  assert.equal(expiredGuest.status, 401);

  // 11. Mesero limpia la mesa M2 (CLEANING -> AVAILABLE)
  const cleanRes = await apiJson('/api/tables/tbl_02', {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${waiterToken}` },
    body: JSON.stringify({ status: 'AVAILABLE' }),
  });
  assert.equal(cleanRes.status, 200);
  assert.equal(cleanRes.data.status, 'AVAILABLE');

  // 12. Verificar factura generada por DIAN Sandbox y Dashboard analítico
  const inv = await prisma.electronicInvoice.findFirst({
    where: { tableSessionId: sessionId },
  });
  assert.ok(inv);

  const dash = await apiJson('/api/analytics/dashboard', {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(dash.status, 200);
  assert.ok(dash.data.kpis.closedTablesCount >= 2);

  // 13. Verificar generación masiva de QRs con IP LAN
  const allQrs = await apiJson('/api/tables/qrs/all', {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(allQrs.status, 200);
  assert.ok(allQrs.data.salonEntryQr.pngDataUrl.startsWith('data:image/png;base64,'));
  assert.ok(allQrs.data.tables.length >= 10);

  // 14. Verificar bloqueo por PIN obligatorio al escanear QR sin PIN y login unificado fran@*.com (1234)
  const guestWithoutPin = await apiJson('/api/sessions/guest-enter', {
    method: 'POST',
    body: JSON.stringify({
      codeToken: 'mesa-03-salon',
      alias: 'Carlos',
    }),
  });
  assert.equal(guestWithoutPin.status, 201);
  assert.equal(guestWithoutPin.data.validated, false);
  assert.equal(guestWithoutPin.data.pendingReceptionApproval, true);
  assert.ok(guestWithoutPin.data.sessionId);

  const pendingSess = await prisma.tableSession.findUnique({
    where: { id: guestWithoutPin.data.sessionId },
  });
  assert.ok(pendingSess?.visitPin);

  const guestWithPin = await apiJson('/api/sessions/guest-enter', {
    method: 'POST',
    body: JSON.stringify({
      codeToken: 'mesa-03-salon',
      visitPin: pendingSess.visitPin,
      alias: 'Carlos',
    }),
  });
  assert.equal(guestWithPin.status, 201);
  assert.equal(guestWithPin.data.validated, true);
  assert.ok(guestWithPin.data.guestToken);

  for (const email of ['fran@mesero.com', 'fran@recepcion.com', 'fran@cocina.com']) {
    const franRes = await apiJson('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: '1234' }),
    });
    assert.equal(franRes.status, 201);
    assert.ok(franRes.data.accessToken);
  }

  const wompiCfgRes = await apiJson('/api/payments/staff/wompi-config', {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(wompiCfgRes.status, 200);
  assert.equal(wompiCfgRes.data.env, 'sandbox');
  assert.equal(wompiCfgRes.data.webhookPath, '/api/payments/webhooks/wompi');

  // Limpiar sesión de prueba en tbl_03
  await prisma.tableSession.delete({ where: { id: guestWithPin.data.sessionId } });
  await prisma.table.update({ where: { id: 'tbl_03' }, data: { status: 'AVAILABLE' } });

  // 15. Verificar validación de capacidad y horario en reservas públicas
  const invalidCapacity = await apiJson('/api/tables/public-reservations', {
    method: 'POST',
    body: JSON.stringify({
      tableId: 'tbl_03', // capacity = 2
      customerName: 'Prueba Capacidad',
      customerPhone: '+57 300 000 0000',
      partySize: 6,
      reservedFor: new Date(Date.now() + 2 * 3600 * 1000).toISOString(),
    }),
  });
  assert.equal(invalidCapacity.status, 400);
});
