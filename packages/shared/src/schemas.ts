import { z } from 'zod';
import {
  ASSISTANCE_TYPES,
  FISCAL_DOC_TYPES,
  KITCHEN_STATIONS,
  ORDER_ITEM_STATUSES,
  PAYMENT_METHODS,
  SPLIT_MODES,
  TABLE_SHAPES,
  TABLE_STATUSES,
  TAX_TYPES,
} from './constants';

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(4),
});

export const pinLoginSchema = z.object({
  restaurantId: z.string().min(1),
  branchId: z.string().min(1),
  pin: z.string().regex(/^\d{4,6}$/),
});

export const createTableSchema = z.object({
  number: z.string().min(1).max(20),
  zone: z.string().min(1).max(40).default('Salón'),
  shape: z.enum(TABLE_SHAPES).default('SQUARE'),
  capacity: z.number().int().min(1).max(30),
  posX: z.number().min(-50).max(50).default(0),
  posY: z.number().min(-50).max(50).default(0),
  rotationY: z.number().min(-360).max(360).default(0),
});

export const updateTableLayoutSchema = z.object({
  number: z.string().min(1).max(20).optional(),
  zone: z.string().min(1).max(40).optional(),
  shape: z.enum(TABLE_SHAPES).optional(),
  capacity: z.number().int().min(1).max(30).optional(),
  posX: z.number().min(-50).max(50).optional(),
  posY: z.number().min(-50).max(50).optional(),
  rotationY: z.number().min(-360).max(360).optional(),
  status: z.enum(TABLE_STATUSES).optional(),
});

export const verifyTablePinSchema = z.object({
  codeToken: z.string().min(4),
  visitPin: z.string().regex(/^\d{4}$/).optional(),
  alias: z.string().min(1).max(30).default('Invitado'),
  sessionId: z.string().optional(),
});

export const createReservationSchema = z.object({
  tableId: z.string().min(1),
  customerName: z.string().min(2).max(80),
  customerPhone: z.string().min(7).max(20),
  partySize: z.number().int().min(1).max(24),
  reservedFor: z.string().datetime(),
  notes: z.string().max(250).optional(),
});

export const mergeTablesSchema = z.object({
  masterTableId: z.string().min(1),
  childTableIds: z.array(z.string().min(1)).min(1),
});

export const moveSessionSchema = z.object({
  targetTableId: z.string().min(1),
  keepOldTableDirty: z.boolean().default(true),
});

export const cartMutationSchema = z.object({
  action: z.enum(['ADD', 'UPDATE_QTY', 'REMOVE', 'CLEAR']),
  expectedVersion: z.number().int().min(0),
  menuItemId: z.string().optional(),
  cartItemId: z.string().optional(),
  quantity: z.number().int().min(0).max(500).optional(),
  participantAlias: z.string().min(1).max(30).optional(),
  modifiers: z
    .array(
      z.object({
        groupName: z.string(),
        optionName: z.string(),
        extraPriceCop: z.number().int().min(0).default(0),
      }),
    )
    .default([]),
  notes: z.string().max(200).optional(),
});

export const confirmRoundSchema = z.object({
  expectedCartVersion: z.number().int().min(0),
  idempotencyKey: z.string().min(8).max(120),
  couponCode: z.string().max(40).optional(),
});

export const updateOrderItemStatusSchema = z.object({
  status: z.enum(ORDER_ITEM_STATUSES),
});

export const cancelOrderItemSchema = z.object({
  reason: z.string().min(3).max(200),
  isComplimentary: z.boolean().default(false),
});

export const assistanceRequestSchema = z.object({
  type: z.enum(ASSISTANCE_TYPES),
});

export const createCategorySchema = z.object({
  name: z.string().min(2).max(80),
  sortOrder: z.number().int().min(0).max(999).default(0),
  defaultStation: z.enum(KITCHEN_STATIONS).default('COCINA_CALIENTE'),
});

export const createMenuItemSchema = z.object({
  categoryId: z.string().min(1),
  name: z.string().min(2).max(100),
  description: z.string().max(400).default(''),
  priceCop: z.number().int().min(0),
  taxType: z.enum(TAX_TYPES).default('IMPOCONSUMO_8'),
  taxIncluded: z.boolean().default(true),
  station: z.enum(KITCHEN_STATIONS).default('COCINA_CALIENTE'),
  prepTimeBaseMin: z.number().int().min(1).max(180).default(15),
  allergens: z.array(z.string()).default([]),
  imageUrl: z.string().optional(),
  stockQuantity: z.number().int().min(0).nullable().optional(),
});

export const updateMenuItemSchema = z.object({
  categoryId: z.string().min(1).optional(),
  name: z.string().min(2).max(100).optional(),
  description: z.string().max(400).optional(),
  priceCop: z.number().int().min(0).optional(),
  taxType: z.enum(TAX_TYPES).optional(),
  taxIncluded: z.boolean().optional(),
  station: z.enum(KITCHEN_STATIONS).optional(),
  prepTimeBaseMin: z.number().int().min(1).max(180).optional(),
  allergens: z.array(z.string()).optional(),
  imageUrl: z.string().optional(),
  isAvailable: z.boolean().optional(),
  stockQuantity: z.number().int().min(0).nullable().optional(),
});

export const createStaffUserSchema = z.object({
  name: z.string().min(2).max(80),
  email: z.string().email(),
  role: z.enum(['RECEPTION', 'KDS', 'WAITER', 'ADMIN']),
  password: z.string().min(4).max(100),
  quickPin: z.string().regex(/^\d{4,6}$/).optional(),
});

export const updateStaffUserSchema = z.object({
  name: z.string().min(2).max(80).optional(),
  role: z.enum(['RECEPTION', 'KDS', 'WAITER', 'ADMIN']).optional(),
  active: z.boolean().optional(),
  password: z.string().min(4).max(100).optional(),
  quickPin: z.string().regex(/^\d{4,6}$/).nullable().optional(),
});

export const createDiscountSchema = z.object({
  name: z.string().min(2).max(80),
  code: z.string().max(40).nullable().optional(),
  type: z.enum(['PERCENT', 'FIXED_AMOUNT']),
  value: z.number().int().min(1),
  maxDiscountCop: z.number().int().min(1).nullable().optional(),
  isHappyHour: z.boolean().default(false),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).default([]),
  startTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  endTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
  maxUses: z.number().int().min(1).nullable().optional(),
});

export const initiatePaymentSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  splitMode: z.enum(SPLIT_MODES).default('FULL'),
  splitParts: z.number().int().min(1).max(20).optional(),
  selectedItemIds: z.array(z.string()).optional(),
  partialAmountCop: z.number().int().min(100).optional(),
  tipPercent: z.number().min(0).max(50).optional(),
  customTipCop: z.number().int().min(0).optional(),
  cashReceivedCop: z.number().int().min(0).optional(),
  couponCode: z.string().max(40).optional(),
  idempotencyKey: z.string().min(8).max(120),
  redirectOrigin: z.string().url().optional(),
  customerEmail: z.string().email().optional().or(z.literal('')),
  customerName: z.string().max(120).optional(),
});

export const verifyWompiPaymentSchema = z.object({
  transactionId: z.string().min(4).optional(),
  wompiTransactionId: z.string().min(4).optional(),
  reference: z.string().min(4).optional(),
});

export const updateWompiConfigSchema = z.object({
  env: z.enum(['sandbox', 'production']),
  publicKey: z.string().trim().min(8).max(180),
  privateKey: z.string().trim().max(180).optional().default(''),
  integritySecret: z.string().trim().max(180).optional().default(''),
  eventsSecret: z.string().trim().max(180).optional().default(''),
});

export const issueInvoiceSchema = z.object({
  docType: z.enum(FISCAL_DOC_TYPES).default('ELECTRONIC_POS'),
  customerDocType: z.enum(['CC', 'NIT', 'CE', 'PASAPORTE', 'CONSUMIDOR_FINAL']).default('CONSUMIDOR_FINAL'),
  customerDocNumber: z.string().min(4).max(30).default('222222222222'),
  customerName: z.string().min(2).max(120).default('Consumidor Final'),
  customerEmail: z.string().email().optional().or(z.literal('')),
});

export const creditNoteSchema = z.object({
  reason: z.string().min(5).max(200),
});
