import React, { useEffect, useRef } from 'react';
import { X, FileSpreadsheet, FileText, Printer } from 'lucide-react';
import type { SealApprovalData } from '../../models/sealApproval';
import type { PaymentRequestData } from '../../models/paymentRequest';
import type { PaymentPrevious } from '../../services/paymentAllocations';
import { SealApprovalView } from './SealApprovalView';
import { PaymentRequestView } from './PaymentRequestView';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  busy: boolean;
  message: string | null;
  type: 'seal' | 'payment';
  sealData: SealApprovalData;
  paymentData: PaymentRequestData;
  previousPaymentAmounts?: PaymentPrevious;
  onDownloadExcel: () => void;
  onDownloadPdf: () => void;
  title?: string;
  /** 顯示在工具列下方、可調整列印內容的欄位 */
  children?: React.ReactNode;
}

const actionBase = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-center text-xs font-semibold disabled:opacity-50';

const secondaryAction = actionBase + ' border-slate-300 bg-white text-slate-700 hover:bg-slate-50';

export const PreviewModal: React.FC<Props> = ({
  isOpen,
  onClose,
  busy,
  message,
  type,
  sealData,
  paymentData,
  previousPaymentAmounts,
  onDownloadExcel,
  onDownloadPdf,
  title,
  children,
}) => {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const trigger = document.activeElement;
    titleRef.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="preview-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="form-preview-title"
        className="preview-modal-dialog flex max-h-[94dvh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-white shadow-xl sm:max-h-[90vh] sm:rounded-2xl"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          } else if (event.key === 'Tab') {
            const focusable = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]');
            if (!focusable?.length) return;
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            const target = event.target;
            if (event.shiftKey && (target === first || target === titleRef.current)) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && target === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <div className="no-print space-y-2.5 border-b border-slate-200 bg-slate-50 p-3 sm:px-5">
          <div className="flex items-center justify-between gap-3">
            <h2 ref={titleRef} tabIndex={-1} id="form-preview-title" className="font-bold text-slate-900">
              {title ?? (type === 'seal' ? '用印／簽呈預覽' : '請款單預覽')}
            </h2>
            <button type="button" aria-label="關閉預覽" onClick={onClose} className="rounded-lg p-2 text-slate-600 hover:bg-slate-200">
              <X aria-hidden="true" className="h-5 w-5" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5 sm:flex sm:flex-wrap sm:gap-2">
            <button type="button" onClick={() => window.print()} disabled={busy} className={actionBase + ' border-blue-600 bg-blue-700 text-white hover:bg-blue-800'}>
              <Printer aria-hidden="true" className="hidden h-4 w-4 shrink-0 sm:block" />
              列印／另存 PDF
            </button>
            <button type="button" onClick={onDownloadExcel} disabled={busy} className={secondaryAction}>
              <FileSpreadsheet aria-hidden="true" className="hidden h-4 w-4 shrink-0 sm:block" />
              {type === 'seal' ? '下載 XLSM' : '下載 Excel'}
            </button>
            <button type="button" onClick={onDownloadPdf} disabled={busy} className={secondaryAction}>
              <FileText aria-hidden="true" className="hidden h-4 w-4 shrink-0 sm:block" />
              下載 PDF
            </button>
          </div>
          <p className="text-xs leading-relaxed text-slate-600">
            「列印／另存 PDF」會開啟瀏覽器列印視窗。「下載 PDF」會直接下載單頁 A4。
          </p>
          {children}
          <p className="text-xs text-slate-600 sm:hidden">預覽可左右滑動以查看完整表格。</p>
          {message && <p role="status" className="text-xs font-medium text-blue-800">{message}</p>}
        </div>

        <div tabIndex={0} aria-label="A4 表單內容" className="preview-modal-content flex-1 overflow-auto bg-slate-100 p-3 sm:p-6">
          {type === 'seal' ? (
            <SealApprovalView data={sealData} id="modal-seal-view" />
          ) : (
            <PaymentRequestView data={paymentData} previousAmounts={previousPaymentAmounts} id="modal-payment-view" />
          )}
        </div>
      </div>
    </div>
  );
};
