import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateLineBreakdown,
  calculateColombianBillSummary,
  splitAmountEquallyCop,
  roundCashCop,
  calculateCashChangeCop,
  toWompiCents,
  canTransitionTable,
  canTransitionOrderItem,
} from './index';

test('desglose inverso Impoconsumo 8% cuando el precio ya incluye impuesto', () => {
  const res = calculateLineBreakdown({
    unitPriceCop: 54000,
    quantity: 1,
    taxType: 'IMPOCONSUMO_8',
    taxIncluded: true,
  });
  assert.equal(res.grossTotalCop, 54000);
  assert.equal(res.baseCop, 50000);
  assert.equal(res.impoconsumoCop, 4000);
  assert.equal(res.vatCop, 0);
});

test('cálculo mixto de impuestos + descuento + propina voluntaria sin gravar propina', () => {
  const summary = calculateColombianBillSummary(
    [
      { unitPriceCop: 54000, quantity: 1, taxType: 'IMPOCONSUMO_8', taxIncluded: true },
      { unitPriceCop: 11900, quantity: 1, taxType: 'IVA_19', taxIncluded: true },
    ],
    {
      tipPercent: 10,
    },
  );
  // Base = 50.000 + 10.000 = 60.000; Impoconsumo = 4.000; IVA = 1.900; Propina 10% sobre base = 6.000
  assert.equal(summary.subtotalBaseCop, 60000);
  assert.equal(summary.impoconsumoCop, 4000);
  assert.equal(summary.vatCop, 1900);
  assert.equal(summary.tipCop, 6000);
  assert.equal(summary.grandTotalCop, 71900);
});

test('división exacta en 3 partes iguales con residuo determinista y redondeo efectivo', () => {
  const shares = splitAmountEquallyCop(100000, 3);
  assert.deepEqual(shares, [33333, 33333, 33334]);
  assert.equal(shares.reduce((a, b) => a + b, 0), 100000);
  assert.equal(roundCashCop(33333, 50), 33350);
  assert.equal(calculateCashChangeCop(33350, 50000), 16650);
  assert.equal(toWompiCents(33333), 3333300);
});

test('máquina de estados de mesa y KDS respeta transiciones válidas', () => {
  assert.equal(canTransitionTable('AVAILABLE', 'OCCUPIED'), true);
  assert.equal(canTransitionTable('CLEANING', 'OCCUPIED'), false);
  assert.equal(canTransitionOrderItem('RECEIVED', 'PREPARING'), true);
  assert.equal(canTransitionOrderItem('CANCELLED', 'READY'), false);
});
