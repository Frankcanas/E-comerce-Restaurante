import type { OrderItemStatus, PaymentStatus, TableStatus } from './constants';

const TABLE_TRANSITIONS: Record<TableStatus, TableStatus[]> = {
  AVAILABLE: ['RESERVED', 'OCCUPIED', 'MERGED'],
  RESERVED: ['OCCUPIED', 'AVAILABLE'],
  OCCUPIED: ['PAYMENT_PENDING', 'CLEANING', 'AVAILABLE'],
  PAYMENT_PENDING: ['OCCUPIED', 'CLEANING'],
  CLEANING: ['AVAILABLE'],
  MERGED: ['AVAILABLE', 'CLEANING'],
};

const ORDER_ITEM_TRANSITIONS: Record<OrderItemStatus, OrderItemStatus[]> = {
  RECEIVED: ['PREPARING', 'READY', 'CANCELLED'],
  PREPARING: ['READY', 'CANCELLED'],
  READY: ['DELIVERED', 'CANCELLED'],
  DELIVERED: ['CANCELLED'],
  CANCELLED: [],
};

const PAYMENT_TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  INITIATED: ['VERIFYING', 'APPROVED', 'REJECTED', 'EXPIRED'],
  VERIFYING: ['APPROVED', 'REJECTED', 'EXPIRED'],
  APPROVED: ['REFUNDED'],
  REJECTED: [],
  EXPIRED: [],
  REFUNDED: [],
};

export function canTransitionTable(from: TableStatus, to: TableStatus): boolean {
  if (from === to) return true;
  return TABLE_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionOrderItem(
  from: OrderItemStatus,
  to: OrderItemStatus,
): boolean {
  if (from === to) return true;
  return ORDER_ITEM_TRANSITIONS[from]?.includes(to) ?? false;
}

export function canTransitionPayment(from: PaymentStatus, to: PaymentStatus): boolean {
  if (from === to) return true;
  return PAYMENT_TRANSITIONS[from]?.includes(to) ?? false;
}
