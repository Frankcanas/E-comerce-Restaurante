import { TAX_RATE_BPS, type TaxType } from './constants';

export interface LinePricingInput {
  unitPriceCop: number;
  modifiersTotalCop?: number;
  quantity: number;
  taxType: TaxType;
  taxIncluded: boolean;
  isComplimentary?: boolean;
}

export interface LineTaxBreakdown {
  grossTotalCop: number;
  baseCop: number;
  impoconsumoCop: number;
  vatCop: number;
  taxCop: number;
}

export interface DiscountEvaluationInput {
  type: 'PERCENT' | 'FIXED_AMOUNT';
  value: number;
  maxDiscountCop?: number | null;
}

export interface BillSummaryResult {
  grossItemsCop: number;
  discountCop: number;
  subtotalBaseCop: number;
  impoconsumoCop: number;
  vatCop: number;
  totalTaxCop: number;
  tipCop: number;
  totalConsumptionCop: number;
  grandTotalCop: number;
}

export function roundHalfUp(value: number): number {
  return Math.round(value);
}

/**
 * Calcula base gravable e impuesto de una línea en COP soportando precio con impuesto incluido o más impuesto.
 */
export function calculateLineBreakdown(input: LinePricingInput): LineTaxBreakdown {
  if (input.isComplimentary || input.quantity <= 0) {
    return {
      grossTotalCop: 0,
      baseCop: 0,
      impoconsumoCop: 0,
      vatCop: 0,
      taxCop: 0,
    };
  }

  const unitTotal = Math.max(0, roundHalfUp(input.unitPriceCop + (input.modifiersTotalCop ?? 0)));
  const rawTotal = unitTotal * input.quantity;
  const rateBps = TAX_RATE_BPS[input.taxType];
  const rate = rateBps / 10_000;

  let baseCop = rawTotal;
  let taxCop = 0;
  let grossTotalCop = rawTotal;

  if (rate > 0) {
    if (input.taxIncluded) {
      baseCop = roundHalfUp(rawTotal / (1 + rate));
      taxCop = rawTotal - baseCop;
      grossTotalCop = rawTotal;
    } else {
      baseCop = rawTotal;
      taxCop = roundHalfUp(rawTotal * rate);
      grossTotalCop = baseCop + taxCop;
    }
  }

  const impoconsumoCop = input.taxType === 'IMPOCONSUMO_8' ? taxCop : 0;
  const vatCop = input.taxType === 'IVA_19' || input.taxType === 'IVA_5' ? taxCop : 0;

  return {
    grossTotalCop,
    baseCop,
    impoconsumoCop,
    vatCop,
    taxCop,
  };
}

/**
 * Calcula descuento en COP respetando límites y sin exceder el monto base.
 */
export function calculateDiscountCop(
  grossAmountCop: number,
  discount?: DiscountEvaluationInput | null,
): number {
  if (!discount || grossAmountCop <= 0 || discount.value <= 0) {
    return 0;
  }
  let amount = 0;
  if (discount.type === 'PERCENT') {
    const pct = Math.min(100, Math.max(0, discount.value));
    amount = roundHalfUp((grossAmountCop * pct) / 100);
  } else {
    amount = roundHalfUp(discount.value);
  }
  if (discount.maxDiscountCop && discount.maxDiscountCop > 0) {
    amount = Math.min(amount, discount.maxDiscountCop);
  }
  return Math.min(grossAmountCop, Math.max(0, amount));
}

/**
 * Calcula la propina voluntaria (Ley 1935/2018) sobre el subtotal base sin impuestos.
 */
export function calculateVoluntaryTipCop(
  subtotalBaseAfterDiscountCop: number,
  options: { tipPercent?: number; customTipCop?: number },
): number {
  if (options.customTipCop !== undefined && options.customTipCop !== null) {
    return Math.max(0, roundHalfUp(options.customTipCop));
  }
  const pct = Math.max(0, options.tipPercent ?? 0);
  if (pct <= 0 || subtotalBaseAfterDiscountCop <= 0) {
    return 0;
  }
  return roundHalfUp((subtotalBaseAfterDiscountCop * pct) / 100);
}

/**
 * Calcula resumen fiscal completo de una cuenta en Colombia prorrateando descuentos proporcionalmente por impuesto.
 */
export function calculateColombianBillSummary(
  lines: LinePricingInput[],
  options?: {
    discount?: DiscountEvaluationInput | null;
    tipPercent?: number;
    customTipCop?: number;
  },
): BillSummaryResult {
  const breakdowns = lines.map(calculateLineBreakdown);
  const grossItemsCop = breakdowns.reduce((acc, l) => acc + l.grossTotalCop, 0);
  const discountCop = calculateDiscountCop(grossItemsCop, options?.discount);

  if (grossItemsCop === 0) {
    const tipCop = calculateVoluntaryTipCop(0, options ?? {});
    return {
      grossItemsCop: 0,
      discountCop: 0,
      subtotalBaseCop: 0,
      impoconsumoCop: 0,
      vatCop: 0,
      totalTaxCop: 0,
      tipCop,
      totalConsumptionCop: 0,
      grandTotalCop: tipCop,
    };
  }

  const ratioAfterDiscount = (grossItemsCop - discountCop) / grossItemsCop;
  let subtotalBaseCop = 0;
  let impoconsumoCop = 0;
  let vatCop = 0;

  for (const line of breakdowns) {
    if (line.grossTotalCop === 0) continue;
    const adjustedGross = roundHalfUp(line.grossTotalCop * ratioAfterDiscount);
    const totalTaxRateRatio = line.taxCop / line.grossTotalCop;
    const adjustedTax = roundHalfUp(adjustedGross * totalTaxRateRatio);
    const adjustedBase = adjustedGross - adjustedTax;

    subtotalBaseCop += adjustedBase;
    if (line.impoconsumoCop > 0) {
      impoconsumoCop += adjustedTax;
    } else if (line.vatCop > 0) {
      vatCop += adjustedTax;
    }
  }

  const totalTaxCop = impoconsumoCop + vatCop;
  const totalConsumptionCop = subtotalBaseCop + totalTaxCop;
  const tipCop = calculateVoluntaryTipCop(subtotalBaseCop, options ?? {});
  const grandTotalCop = totalConsumptionCop + tipCop;

  return {
    grossItemsCop,
    discountCop,
    subtotalBaseCop,
    impoconsumoCop,
    vatCop,
    totalTaxCop,
    tipCop,
    totalConsumptionCop,
    grandTotalCop,
  };
}

/**
 * Divide un monto en COP en N partes iguales asignando el residuo en pesos a la última cuota.
 */
export function splitAmountEquallyCop(totalCop: number, parts: number): number[] {
  if (parts <= 1) return [Math.max(0, roundHalfUp(totalCop))];
  const sanitizedTotal = Math.max(0, roundHalfUp(totalCop));
  const baseShare = Math.floor(sanitizedTotal / parts);
  const remainder = sanitizedTotal - baseShare * parts;
  const shares = Array.from({ length: parts }, () => baseShare);
  shares[parts - 1] += remainder;
  return shares;
}

/**
 * Redondeo práctico para pagos en efectivo en Colombia ($50 o $100 COP).
 */
export function roundCashCop(amountCop: number, step: 50 | 100 = 50): number {
  return Math.round(amountCop / step) * step;
}

export function calculateCashChangeCop(amountDueCop: number, cashReceivedCop: number): number {
  return Math.max(0, roundHalfUp(cashReceivedCop) - roundHalfUp(amountDueCop));
}

export function toWompiCents(amountCop: number): number {
  return Math.max(0, roundHalfUp(amountCop) * 100);
}

export function formatCop(amountCop: number): string {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0,
  }).format(roundHalfUp(amountCop));
}

/**
 * Evalúa si una franja horaria Happy Hour está activa en la zona horaria America/Bogota.
 */
export function isHappyHourActive(
  rule: { daysOfWeek: number[]; startTime: string; endTime: string },
  now: Date = new Date(),
): boolean {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon';
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const dayMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const currentDay = dayMap[weekdayStr] ?? 1;
  if (!rule.daysOfWeek.includes(currentDay)) return false;

  const hhmm = `${hour === '24' ? '00' : hour}:${minute}`;
  return hhmm >= rule.startTime && hhmm <= rule.endTime;
}

/**
 * Calcula tiempo estimado de preparación según tiempo base del plato y carga actual de su estación.
 */
export function calculateItemPrepEta(
  prepTimeBaseMin: number,
  stationQueuedCount = 0,
): {
  estimatedMinMinutes: number;
  estimatedMaxMinutes: number;
  estimatedRangeLabel: string;
} {
  const safeBase = Math.max(1, Math.round(prepTimeBaseMin || 15));
  const queued = Math.max(0, stationQueuedCount);
  const queueDelayMin = Math.floor(queued / 3) * 3;
  const estimatedMinMinutes = safeBase + queueDelayMin;
  const estimatedMaxMinutes = estimatedMinMinutes + 6 + Math.min(8, Math.floor(queued / 2));
  return {
    estimatedMinMinutes,
    estimatedMaxMinutes,
    estimatedRangeLabel: `${estimatedMinMinutes} - ${estimatedMaxMinutes} min`,
  };
}
