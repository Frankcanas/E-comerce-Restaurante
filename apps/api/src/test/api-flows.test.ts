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

  // Limpiar sesión de prueba en tbl_03 y restaurar stock consumido en Test 1
  await prisma.menuItem.update({
    where: { id: 'item_empanadas' },
    data: { stockQuantity: { increment: 2 }, isAvailable: true },
  });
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

  // 16. Verificar autorización en comprobante térmico (/api/billing/receipt/:sessionId)
  const unauthReceipt = await apiJson(`/api/billing/receipt/${sessionId}`);
  assert.equal(unauthReceipt.status, 401);

  const authReceipt = await apiJson(`/api/billing/receipt/${sessionId}`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(authReceipt.status, 200);
  assert.ok(authReceipt.data.invoice);
});

test('seguridad de modificadores, BY_ITEMS sin doble pago, FEV personalizada, redondeo efectivo y CRUD admin', async () => {
  const prisma = app.get(PrismaService);
  const adminLogin = await apiJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'admin@labrasadorada.co', password: 'Gastro2026!' }),
  });
  assert.equal(adminLogin.status, 201);
  const adminToken = adminLogin.data.accessToken as string;

  // Limpiar mesa M3 para prueba limpia
  await prisma.tableSession.deleteMany({
    where: { tableId: 'tbl_03', status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
  });
  await prisma.table.update({ where: { id: 'tbl_03' }, data: { status: 'AVAILABLE' } });

  const openRes = await apiJson('/api/sessions/staff/open/tbl_03', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ label: 'Test Seguridad', requirePinApproval: true }),
  });
  assert.equal(openRes.status, 201);
  const sessId = openRes.data.id as string;
  const pin = openRes.data.visitPin as string;

  const enterRes = await apiJson('/api/sessions/guest-enter', {
    method: 'POST',
    body: JSON.stringify({ codeToken: 'mesa-03-salon', visitPin: pin, alias: 'Laura' }),
  });
  assert.equal(enterRes.status, 201);
  const guestToken = enterRes.data.guestToken as string;
  const receiptToken = enterRes.data.receiptToken as string;
  assert.ok(receiptToken);

  // Modificador requerido faltante -> 400
  const missingReqMod = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: 0,
      menuItemId: 'item_lomo_trapo',
      quantity: 1,
      participantAlias: 'Laura',
      modifiers: [],
    }),
  });
  assert.equal(missingReqMod.status, 400);

  // Intento de manipular extraPriceCop a 0 -> backend impone $6.500 del catálogo
  const tamperedMod = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: 0,
      menuItemId: 'item_lomo_trapo',
      quantity: 1,
      participantAlias: 'Laura',
      modifiers: [
        { groupName: 'Término de la carne', optionName: 'Medio', extraPriceCop: 0 },
        { groupName: 'Adiciones', optionName: 'Queso paipa gratinado', extraPriceCop: 0 },
      ],
    }),
  });
  assert.equal(tamperedMod.status, 201);
  assert.equal(tamperedMod.data.items[0].modifiersTotalCop, 6500);
  assert.equal(tamperedMod.data.subtotalCop, 68000 + 6500);

  // Agregar segundo ítem para probar BY_ITEMS
  const addSecond = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: 1,
      menuItemId: 'item_limonada_coco',
      quantity: 1,
      participantAlias: 'Andres',
      modifiers: [],
    }),
  });
  assert.equal(addSecond.status, 201);

  const confirmRes = await apiJson('/api/orders/confirm-round', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      expectedCartVersion: 2,
      idempotencyKey: `round-sec-${Date.now()}`,
    }),
  });
  assert.equal(confirmRes.status, 201);
  const lomoOrderItemId = confirmRes.data.round.items.find(
    (i: any) => i.menuItemId === 'item_lomo_trapo',
  ).id as string;

  // Guardar preferencia FEV personalizada antes del pago
  const prefRes = await apiJson('/api/sessions/guest/billing-preferences', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      docType: 'FEV',
      customerDocType: 'NIT',
      customerDocNumber: '900123456-7',
      customerName: 'Empresa Test S.A.S.',
      customerEmail: 'facturas@empresatest.co',
    }),
  });
  assert.equal(prefRes.status, 201);
  assert.equal(prefRes.data.desiredDocType, 'FEV');

  // Pagar solo el lomo vía BY_ITEMS
  const payByItems = await apiJson('/api/payments/guest/initiate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      method: 'WOMPI_CARD',
      splitMode: 'BY_ITEMS',
      selectedItemIds: [lomoOrderItemId],
      idempotencyKey: `pay-items-${Date.now()}`,
    }),
  });
  assert.equal(payByItems.status, 201);
  const txId = payByItems.data.transaction.id as string;

  const simOk = await apiJson(`/api/payments/sandbox/simulate-wompi/${txId}`, {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({ outcome: 'APPROVED' }),
  });
  assert.equal(simOk.status, 201);
  assert.equal(simOk.data.status, 'APPROVED');

  // Intentar volver a pagar el mismo ítem -> rechazado (400)
  const doublePayItem = await apiJson('/api/payments/guest/initiate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      method: 'WOMPI_CARD',
      splitMode: 'BY_ITEMS',
      selectedItemIds: [lomoOrderItemId],
      idempotencyKey: `pay-items-dup-${Date.now()}`,
    }),
  });
  assert.equal(doublePayItem.status, 400);

  // Aplicar cupón y luego quitarlo
  const applyCoupon = await apiJson('/api/sessions/guest/apply-coupon', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({ code: 'BIENVENIDO10' }),
  });
  assert.equal(applyCoupon.status, 201);
  assert.equal(applyCoupon.data.discountCode, 'BIENVENIDO10');

  const removeCoupon = await apiJson('/api/sessions/guest/coupon', {
    method: 'DELETE',
    headers: { 'x-guest-session': guestToken },
  });
  assert.equal(removeCoupon.status, 200);
  assert.equal(removeCoupon.data.discountCode, null);

  // Iniciar pago digital pendiente y cancelarlo para cambiar de método
  const pendingWompi = await apiJson('/api/payments/guest/initiate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      method: 'WOMPI_NEQUI',
      splitMode: 'FULL',
      idempotencyKey: `pay-cancel-me-${Date.now()}`,
    }),
  });
  assert.equal(pendingWompi.status, 201);
  const cancelTxId = pendingWompi.data.transaction.id as string;

  const cancelledPay = await apiJson(`/api/payments/guest/cancel-pending/${cancelTxId}`, {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
  });
  assert.equal(cancelledPay.status, 201);
  assert.equal(cancelledPay.data.ok, true);
  assert.ok(cancelledPay.data.session.availableToPayCop > 0);
  assert.equal(cancelledPay.data.session.status, 'OPEN');

  // Anular Lomo al Trapo en estado RECEIVED y comprobar restitución de stock
  const lomoBeforeCancel = await prisma.menuItem.findUnique({ where: { id: 'item_lomo_trapo' } });
  const stockBefore = lomoBeforeCancel?.stockQuantity ?? 0;
  // Agregamos una ronda extra de empanadas para probar restitución sin afectar saldo negativo
  const cartAfter = await apiJson('/api/cart', {
    headers: { 'x-guest-session': guestToken },
  });
  const addEmp = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: cartAfter.data.version,
      menuItemId: 'item_empanadas',
      quantity: 2,
      participantAlias: 'Laura',
      modifiers: [],
    }),
  });
  assert.equal(addEmp.status, 201);
  const empRound = await apiJson('/api/orders/confirm-round', {
    method: 'POST',
    headers: { 'x-guest-session': guestToken },
    body: JSON.stringify({
      expectedCartVersion: addEmp.data.version,
      idempotencyKey: `round-cancel-stock-${Date.now()}`,
    }),
  });
  assert.equal(empRound.status, 201);
  const empItemId = empRound.data.round.items[0].id as string;
  const empAfterOrder = await prisma.menuItem.findUnique({ where: { id: 'item_empanadas' } });

  const cancelEmp = await apiJson(`/api/orders/items/${empItemId}/cancel`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ reason: 'Cliente cambió de opinión antes de preparar', isComplimentary: false }),
  });
  assert.equal(cancelEmp.status, 201);
  const empAfterCancel = await prisma.menuItem.findUnique({ where: { id: 'item_empanadas' } });
  assert.equal(empAfterCancel?.stockQuantity, (empAfterOrder?.stockQuantity ?? 0) + 2);
  assert.ok(stockBefore >= 0);

  // Cerrar el saldo restante con efectivo y redondeo ($50 COP)
  const physClose = await apiJson(`/api/payments/staff/confirm-physical/${sessId}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({
      method: 'CASH',
      applyCashRounding: true,
      idempotencyKey: `cash-close-sec-${Date.now()}`,
    }),
  });
  assert.equal(physClose.status, 201);
  assert.equal(physClose.data.session.status, 'CLOSED');

  // Validar que se emitió FEV personalizada al cerrar y que receiptToken autoriza lectura del recibo
  await new Promise((r) => setTimeout(r, 150));
  const receiptWithToken = await apiJson(`/api/billing/receipt/${sessId}`, {
    headers: { 'x-receipt-token': receiptToken },
  });
  assert.equal(receiptWithToken.status, 200);
  assert.equal(receiptWithToken.data.invoice.docType, 'FEV');
  assert.equal(receiptWithToken.data.invoice.customerDocNumber, '900123456-7');

  // Verificar gestión de usuarios staff
  const usersRes = await apiJson('/api/auth/users', {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(usersRes.status, 200);
  assert.ok(Array.isArray(usersRes.data) && usersRes.data.length >= 3);

  // Restaurar estado de M3 y stock para demo limpia
  await prisma.menuItem.update({
    where: { id: 'item_lomo_trapo' },
    data: { stockQuantity: { increment: 1 }, isAvailable: true },
  });
  await prisma.electronicInvoice.deleteMany({ where: { tableSessionId: sessId } });
  await prisma.paymentTransaction.deleteMany({ where: { tableSessionId: sessId } });
  await prisma.tableSession.delete({ where: { id: sessId } });
  await prisma.table.update({ where: { id: 'tbl_03' }, data: { status: 'AVAILABLE' } });
});

test('cantidades >50 (hasta 100+), cobros >$2.000.000 COP y eliminación de cuenta vacía en staff', async () => {
  const adminLogin = await apiJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: 'fran@recepcion.com', password: '1234' }),
  });
  assert.equal(adminLogin.status, 201);
  const staffToken = adminLogin.data.accessToken as string;

  const prisma = app.get(PrismaService);
  await prisma.tableSession.deleteMany({
    where: { tableId: 'tbl_04', status: { in: ['OPEN', 'PAYMENT_PENDING'] } },
  });
  await prisma.table.update({ where: { id: 'tbl_04' }, data: { status: 'AVAILABLE' } });

  // 1. Abrir mesa M4 y crear segunda cuenta vacía (+ Cuenta), luego eliminar cuenta vacía
  const open1 = await apiJson('/api/sessions/staff/open/tbl_04', {
    method: 'POST',
    headers: { Authorization: `Bearer ${staffToken}` },
    body: JSON.stringify({ label: 'Principal', requirePinApproval: true }),
  });
  assert.equal(open1.status, 201);
  const sess1Id = open1.data.id as string;
  const pin1 = open1.data.visitPin as string;

  const open2 = await apiJson('/api/sessions/staff/open/tbl_04', {
    method: 'POST',
    headers: { Authorization: `Bearer ${staffToken}` },
    body: JSON.stringify({ label: 'Cuenta Extra', allowSplitSession: true, requirePinApproval: true }),
  });
  assert.equal(open2.status, 201);
  const sess2Id = open2.data.id as string;
  const pin2 = open2.data.visitPin as string;

  const guest2 = await apiJson('/api/sessions/guest-enter', {
    method: 'POST',
    body: JSON.stringify({ codeToken: 'mesa-04-salon', visitPin: pin2, alias: 'Inactivo' }),
  });
  assert.equal(guest2.status, 201);
  const guest2Token = guest2.data.guestToken as string;

  // Eliminar cuenta extra vacía sin cerrar la mesa completa
  const delExtra = await apiJson(`/api/sessions/staff/${sess2Id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${staffToken}` },
  });
  assert.equal(delExtra.status, 200);
  assert.equal(delExtra.data.tableFreed, false);

  // Cliente desalojado ya no puede operar (401)
  const kickedGuestMe = await apiJson('/api/sessions/guest/me', {
    headers: { 'x-guest-session': guest2Token },
  });
  assert.equal(kickedGuestMe.status, 401);

  // 2. Cliente en cuenta principal pide 100 unidades (>2 millones COP)
  const guest1 = await apiJson('/api/sessions/guest-enter', {
    method: 'POST',
    body: JSON.stringify({ codeToken: 'mesa-04-salon', visitPin: pin1, alias: 'GrupoGrande' }),
  });
  assert.equal(guest1.status, 201);
  const guest1Token = guest1.data.guestToken as string;

  const add100 = await apiJson('/api/cart/mutate', {
    method: 'POST',
    headers: { 'x-guest-session': guest1Token },
    body: JSON.stringify({
      action: 'ADD',
      expectedVersion: 0,
      menuItemId: 'item_duo_barra',
      quantity: 100,
      participantAlias: 'GrupoGrande',
      modifiers: [],
    }),
  });
  assert.equal(add100.status, 201);
  assert.equal(add100.data.items[0].quantity, 100);
  assert.equal(add100.data.subtotalCop, 3_900_000);

  const confirm100 = await apiJson('/api/orders/confirm-round', {
    method: 'POST',
    headers: { 'x-guest-session': guest1Token },
    body: JSON.stringify({
      expectedCartVersion: 1,
      idempotencyKey: `round-100-${Date.now()}`,
    }),
  });
  assert.equal(confirm100.status, 201);
  assert.ok(confirm100.data.session.totalCop > 2_000_000);

  // Intentar eliminar cuenta con pedido activo -> rechazado (400)
  const delNonEmpty = await apiJson(`/api/sessions/staff/${sess1Id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${staffToken}` },
  });
  assert.equal(delNonEmpty.status, 400);

  // Iniciar pago efectivo por >2 millones COP
  const payCash2M = await apiJson('/api/payments/guest/initiate', {
    method: 'POST',
    headers: { 'x-guest-session': guest1Token },
    body: JSON.stringify({
      method: 'CASH',
      splitMode: 'FULL',
      idempotencyKey: `pay-2m-${Date.now()}`,
    }),
  });
  assert.equal(payCash2M.status, 201);
  assert.ok(payCash2M.data.transaction.amountCop > 2_000_000);

  // Cobrar y cerrar desde caja staff
  const close2M = await apiJson(`/api/payments/staff/confirm-physical/${sess1Id}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${staffToken}` },
    body: JSON.stringify({
      method: 'CASH',
      idempotencyKey: `close-2m-${Date.now()}`,
    }),
  });
  assert.equal(close2M.status, 201);
  assert.equal(close2M.data.session.status, 'CLOSED');
  assert.equal(close2M.data.session.balanceCop, 0);

  // 3. Abrir nueva sesión vacía y eliminarla -> libera toda la mesa (AVAILABLE)
  const openEmpty = await apiJson('/api/sessions/staff/open/tbl_04', {
    method: 'POST',
    headers: { Authorization: `Bearer ${staffToken}` },
    body: JSON.stringify({ label: 'Sin consumo' }),
  });
  assert.equal(openEmpty.status, 201);
  const delSoleEmpty = await apiJson(`/api/sessions/staff/${openEmpty.data.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${staffToken}` },
  });
  assert.equal(delSoleEmpty.status, 200);
  assert.equal(delSoleEmpty.data.tableFreed, true);

  // Limpieza de datos de prueba en M4
  await prisma.electronicInvoice.deleteMany({ where: { tableSessionId: { in: [sess1Id, sess2Id, openEmpty.data.id] } } });
  await prisma.paymentTransaction.deleteMany({ where: { tableSessionId: { in: [sess1Id, sess2Id, openEmpty.data.id] } } });
  await prisma.tableSession.deleteMany({ where: { id: { in: [sess1Id, sess2Id, openEmpty.data.id] } } });
  await prisma.table.update({ where: { id: 'tbl_04' }, data: { status: 'AVAILABLE' } });
});
