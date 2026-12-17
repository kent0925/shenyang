import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardList, X } from 'lucide-react';
import type { BudgetItem, FormRecord } from '../../models/backend';
import { backendStorageService } from '../../services/backendStorage';
import { summarizeBudgetClaims } from '../../services/paymentHistory';
import { formatCurrency } from '../../utils/format';

interface BudgetClaimSummaryProps {
  budget: BudgetItem;
  year: number;
}

export function BudgetClaimSummaryButton({ budget, year }: BudgetClaimSummaryProps) {
  const [isOpen, setIsOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setIsOpen(true)}
        className="inline-flex min-h-9 items-center justify-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-semibold text-blue-700 hover:border-blue-200 hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600"
      >
        <ClipboardList aria-hidden="true" className="h-3.5 w-3.5" />
        請款摘要
      </button>
      {isOpen && <BudgetClaimSummaryDialog budget={budget} year={year} onDismiss={() => setIsOpen(false)} />}
    </>
  );
}

function BudgetClaimSummaryDialog({ budget, year, onDismiss }: BudgetClaimSummaryProps & { onDismiss: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [forms, setForms] = useState<FormRecord[] | null>();
  const [retry, setRetry] = useState(0);
  const { projectId } = budget;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  useEffect(() => {
    let current = true;
    backendStorageService.listForms({ year, projectId, formType: 'payment_request' })
      .then(records => {
        if (current) setForms(records);
      })
      .catch(() => {
        if (current) setForms(null);
      });
    return () => { current = false; };
  }, [year, projectId, retry]);

  const summary = forms && summarizeBudgetClaims(budget, forms);
  const metrics = summary && [
    { label: '已請期數', value: `${summary.installmentCount} 期` },
    { label: '累計請款', value: `NT$ ${formatCurrency(summary.claimedAmount)}` },
    { label: '剩餘預算', value: `NT$ ${formatCurrency(summary.remainingBudget)}` },
    { label: '累計保留款', value: `NT$ ${formatCurrency(summary.retentionAmount)}` },
  ];

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        onDismiss();
      }}
      className="no-print fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xl backdrop:bg-slate-900/50 sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={titleId} className="text-lg font-bold">請款摘要</h2>
          <p className="mt-1 break-words text-sm text-slate-600">{year} 年度 · {budget.itemName}</p>
        </div>
        <button type="button" onClick={onDismiss} aria-label="關閉請款摘要" className="shrink-0 rounded-lg p-2 text-slate-600 hover:bg-slate-100">
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </div>

      {forms === undefined && <p role="status" className="mt-4 text-sm text-slate-600">讀取請款摘要中…</p>}
      {forms === null && (
        <div className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          <p role="alert">暫時無法取得請款摘要。</p>
          <button
            type="button"
            className="mt-2 font-semibold underline"
            onClick={() => {
              setForms(undefined);
              setRetry(count => count + 1);
            }}
          >
            重新載入
          </button>
        </div>
      )}
      {summary && metrics && (
        <>
          <dl className="mt-4 grid grid-cols-2 gap-2">
            {metrics.map(({ label, value }) => (
              <div key={label} className="min-w-0 rounded-lg bg-slate-50 p-2.5 sm:p-3">
                <dt className="text-xs text-slate-600">{label}</dt>
                <dd className="mt-1 break-words text-sm font-semibold tabular-nums text-slate-900 sm:text-base">{value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-xs leading-relaxed text-slate-600">
            統計已送審、已核准及已付款的系統請款。同一期次只算一期。剩餘預算為有效預算扣除累計請款。
          </p>
          {summary.missingInstallmentCount > 0 && (
            <p className="mt-1 text-xs text-slate-600">另有 {summary.missingInstallmentCount} 張未填期次，金額已列入加總。</p>
          )}
        </>
      )}
    </dialog>,
    document.body
  );
}
