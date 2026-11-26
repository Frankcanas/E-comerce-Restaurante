export const TABLE_STATUSES = [
  'AVAILABLE',
  'RESERVED',
  'OCCUPIED',
  'PAYMENT_PENDING',
  'CLEANING',
  'MERGED',
] as const;
export type TableStatus = (typeof TABLE_STATUSES)[number];

export const TABLE_SHAPES = ['SQUARE', 'ROUND', 'RECT'] as const;
export type TableShape = (typeof TABLE_SHAPES)[number];

export const TAX_TYPES = [
  'IMPOCONSUMO_8',
  'IVA_19',
  'IVA_5',
  'EXEMPT_0',
] as const;
export type TaxType = (typeof TAX_TYPES)[number];

export const TAX_RATE_BPS: Record<TaxType, number> = {
  IMPOCONSUMO_8: 800,
  IVA_19: 1900,
  IVA_5: 500,
  EXEMPT_0: 0,
};

export const KITCHEN_STATIONS = [
  'COCINA_CALIENTE',
  'COCINA_FRIA',
  'BARRA',
  'POSTRES',
] as const;
export type KitchenStation = (typeof KITCHEN_STATIONS)[number];

export const ORDER_ITEM_STATUSES = [
  'RECEIVED',
  'PREPARING',
  'READY',
  'DELIVERED',
  'CANCELLED',
] as const;
export type OrderItemStatus = (typeof ORDER_ITEM_STATUSES)[number];

export const USER_ROLES = ['ADMIN', 'RECEPTION', 'KDS', 'WAITER'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const PAYMENT_METHODS = [
  'WOMPI_NEQUI',
  'WOMPI_DAVIPLATA',
  'WOMPI_PSE',
  'WOMPI_CARD',
  'CASH',
  'POS_CARD',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = [
  'INITIATED',
  'VERIFYING',
  'APPROVED',
  'REJECTED',
  'EXPIRED',
  'REFUNDED',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const SPLIT_MODES = ['FULL', 'EQUAL', 'BY_ITEMS', 'PARTIAL'] as const;
export type SplitMode = (typeof SPLIT_MODES)[number];

export const FISCAL_DOC_TYPES = [
  'ELECTRONIC_POS',
  'FEV',
  'CREDIT_NOTE',
] as const;
export type FiscalDocType = (typeof FISCAL_DOC_TYPES)[number];

export const DIAN_STATUSES = [
  'QUEUED',
  'SENT',
  'ACCEPTED',
  'DIAN_PENDING_RETRY',
  'ERROR',
] as const;
export type DianStatus = (typeof DIAN_STATUSES)[number];

export const DIAN_PROVIDERS = ['SANDBOX', 'SIIGO', 'ALEGRA', 'DATAICO'] as const;
export type DianProviderName = (typeof DIAN_PROVIDERS)[number];

export const ASSISTANCE_TYPES = [
  'CALL_WAITER',
  'CUTLERY_NAPKINS',
  'CLEAN_TABLE',
] as const;
export type AssistanceType = (typeof ASSISTANCE_TYPES)[number];

export const RESERVATION_STATUSES = [
  'CONFIRMED',
  'CHECKED_IN',
  'CANCELLED',
  'NO_SHOW',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const PUBLIC_TABLE_COLOR_MAP: Record<
  TableStatus,
  { color: 'GREEN' | 'YELLOW' | 'RED'; label: string }
> = {
  AVAILABLE: { color: 'GREEN', label: 'Libre' },
  RESERVED: { color: 'YELLOW', label: 'Reservada' },
  OCCUPIED: { color: 'RED', label: 'Ocupada' },
  PAYMENT_PENDING: { color: 'RED', label: 'Ocupada' },
  CLEANING: { color: 'RED', label: 'No disponible' },
  MERGED: { color: 'RED', label: 'Ocupada' },
};

export const CONSUMIDOR_FINAL_DOC = '222222222222';
export const CONSUMIDOR_FINAL_NAME = 'Consumidor Final';

export const TIP_LEGAL_NOTICE_CO =
  'Ley 1935 de 2018: La propina es estrictamente voluntaria. Puede aceptarla, modificarla o negarse a pagarla sin afectar la calidad del servicio.';

export const SOCKET_EVENTS = {
  TABLE_STATUS_CHANGED: 'table:status_changed',
  TABLE_LAYOUT_UPDATED: 'table:layout_updated',
  CART_UPDATED: 'cart:updated',
  ORDER_ROUND_CREATED: 'order:round_created',
  ORDER_ITEM_STATUS_CHANGED: 'order:item_status_changed',
  WAITER_ASSISTANCE_REQUESTED: 'waiter:assistance_requested',
  MENU_AVAILABILITY_CHANGED: 'menu:availability_changed',
  PAYMENT_UPDATED: 'payment:updated',
  INVOICE_UPDATED: 'invoice:updated',
} as const;

export const socketRoomFor = {
  reception: (restaurantId: string, branchId: string) =>
    `tenant:${restaurantId}:branch:${branchId}:reception`,
  kds: (restaurantId: string, branchId: string, station: string) =>
    `tenant:${restaurantId}:branch:${branchId}:kds:${station}`,
  waiters: (restaurantId: string, branchId: string) =>
    `tenant:${restaurantId}:branch:${branchId}:waiters`,
  publicMap: (restaurantId: string, branchId: string) =>
    `tenant:${restaurantId}:branch:${branchId}:public_map`,
  session: (sessionId: string) => `session:${sessionId}`,
};
