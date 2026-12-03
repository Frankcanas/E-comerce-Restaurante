'use client';

import { useEffect, useState } from 'react';
import { formatCop } from '@gastro-qr/shared';
import { apiFetch, getStoredStaffAuth } from '@/lib/api';

interface ReceiptData {
  restaurant: { name: string; nit: string };
  branch: { name: string; address: string; phone: string };
  tableNumber: string;
  sessionId: string;
  openedAt: string;
  closedAt: string | null;
  items: Array<{
    name: string;
    quantity: number;
    unitTotalCop: number;
    lineTotalCop: number;
    isComplimentary: boolean;
    alias: string;
  }>;
  subtotalBaseCop: number;
  discountCop: number;
  impoconsumoCop: number;
  vatCop: number;
  tipCop: number;
  totalCop: number;
  paidCop: number;
  balanceCop: number;
  invoice: {
    docType: string;
    invoiceNumber: string | null;
    cufeCude: string | null;
    dianStatus: string;
    customerDocNumber: string;
    customerName: string;
  } | null;
  tipLegalNotice: string;
}

export function ThermalReceiptModal({
  sessionId,
  staffToken,
  guestToken,
  receiptToken,
  onClose,
}: {
  sessionId: string;
  staffToken?: string | null;
  guestToken?: string | null;
  receiptToken?: string | null;
  onClose: () => void;
}) {
  const [data, setData] = useState<ReceiptData | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fallbackStaff = staffToken ?? getStoredStaffAuth()?.token ?? null;
    apiFetch<ReceiptData>(`/api/billing/receipt/${sessionId}`, {
      staffToken: fallbackStaff,
      guestToken,
      receiptToken,
    })
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Error cargando tirilla'));
  }, [sessionId, staffToken, guestToken, receiptToken]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 print:bg-white print:p-0">
      <div className="max-h-[90vh] w-full max-w-sm overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl print:max-h-none print:shadow-none">
        <div className="mb-3 flex items-center justify-between print:hidden">
          <h3 className="text-sm font-bold text-slate-900">Pre-Cuenta / Tirilla 80mm</h3>
          <div className="flex gap-2">
            <button
              onClick={() => window.print()}
              className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Imprimir 80mm
            </button>
            <button
              onClick={onClose}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700"
            >
              Cerrar
            </button>
          </div>
        </div>

        {error && <p className="text-xs text-red-600">{error}</p>}
        {!data && !error && <p className="text-xs text-slate-500">Cargando comprobante...</p>}

        {data && (
          <div className="font-mono text-[12px] leading-relaxed text-slate-900">
            <div className="border-b border-dashed border-slate-400 pb-2 text-center">
              <p className="text-sm font-bold uppercase">{data.restaurant.name}</p>
              <p>NIT: {data.restaurant.nit}</p>
              <p>{data.branch.name}</p>
              <p>{data.branch.address}</p>
              <p>Tel: {data.branch.phone}</p>
            </div>

            <div className="border-b border-dashed border-slate-400 py-2">
              <p>
                <strong>Mesa:</strong> {data.tableNumber}
              </p>
              <p>
                <strong>Sesión:</strong> {data.sessionId.slice(-8)}
              </p>
              <p>
                <strong>Fecha:</strong>{' '}
                {new Date(data.closedAt || data.openedAt).toLocaleString('es-CO')}
              </p>
              {data.invoice && (
                <>
                  <p>
                    <strong>Doc. Fiscal:</strong> {data.invoice.docType}{' '}
                    {data.invoice.invoiceNumber || '(En cola DIAN)'}
                  </p>
                  <p>
                    <strong>Adquirente:</strong> {data.invoice.customerName} (
                    {data.invoice.customerDocNumber})
                  </p>
                  <p>
                    <strong>Estado DIAN:</strong> {data.invoice.dianStatus}
                  </p>
                </>
              )}
            </div>

            <div className="border-b border-dashed border-slate-400 py-2">
              <div className="mb-1 flex justify-between font-bold">
                <span>CANT · DESCRIPCIÓN</span>
                <span>TOTAL</span>
              </div>
              {data.items.map((it, i) => (
                <div key={i} className="flex justify-between gap-2">
                  <span>
                    {it.quantity}x {it.name}{' '}
                    {it.isComplimentary ? '(CORTESÍA)' : ''}
                  </span>
                  <span>{formatCop(it.lineTotalCop)}</span>
                </div>
              ))}
            </div>

            <div className="space-y-0.5 border-b border-dashed border-slate-400 py-2">
              <div className="flex justify-between">
                <span>Base Gravable:</span>
                <span>{formatCop(data.subtotalBaseCop)}</span>
              </div>
              {data.discountCop > 0 && (
                <div className="flex justify-between text-emerald-700">
                  <span>Descuentos:</span>
                  <span>-{formatCop(data.discountCop)}</span>
                </div>
              )}
              {data.impoconsumoCop > 0 && (
                <div className="flex justify-between">
                  <span>Impoconsumo (8%):</span>
                  <span>{formatCop(data.impoconsumoCop)}</span>
                </div>
              )}
              {data.vatCop > 0 && (
                <div className="flex justify-between">
                  <span>IVA (19%/5%):</span>
                  <span>{formatCop(data.vatCop)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span>Propina Voluntaria:</span>
                <span>{formatCop(data.tipCop)}</span>
              </div>
              <div className="flex justify-between pt-1 text-sm font-bold">
                <span>TOTAL:</span>
                <span>{formatCop(data.totalCop)}</span>
              </div>
              <div className="flex justify-between">
                <span>Pagado:</span>
                <span>{formatCop(data.paidCop)}</span>
              </div>
              {data.balanceCop > 0 && (
                <div className="flex justify-between font-bold text-red-700">
                  <span>Saldo Pendiente:</span>
                  <span>{formatCop(data.balanceCop)}</span>
                </div>
              )}
            </div>

            {data.invoice?.cufeCude && (
              <p className="mt-2 break-all text-[10px] text-slate-600">
                CUFE/CUDE: {data.invoice.cufeCude}
              </p>
            )}
            <p className="mt-2 text-center text-[10px] text-slate-600">
              {data.tipLegalNotice}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
