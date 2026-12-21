import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, Undo2 } from 'lucide-react';
import type { ClaimOutcomeStatus } from '../../models/backend';
import type { UnconfirmedClaim } from '../../services/paymentHistory';
import { formatCurrency } from '../../utils/format';

interface Props {
  claims: UnconfirmedClaim[];
  /** 說明為何此時要確認（開啟請款單／計算前期累計） */
  reason: string;
  /** 送出確認結果；失敗時丟出錯誤訊息，由對話框顯示 */
  onConfirm: (outcomes: Record<string, ClaimOutcomeStatus>) => Promise<void>;
  /** 稍後再確認：不變更任何狀態 */
  onLater: () => void;
}

/**
 * 前期請款結果確認：第一步勾選請款成功的單，第二步核對成功／退回清單後才寫入。
 * 未勾選者標記為退回，不再計入前期累計、期次與預算。
 */
export const ClaimConfirmationDialog: React.FC<Props> = ({ claims, reason, onConfirm, onLater }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [succeeded, setSucceeded] = useState(() => new Set(claims.map(claim => claim.formId)));
  const [step, setStep] = useState<'select' | 'review'>('select');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const approved = useMemo(() => claims.filter(claim => succeeded.has(claim.formId)), [claims, succeeded]);
  const rejected = useMemo(() => claims.filter(claim => !succeeded.has(claim.formId)), [claims, succeeded]);
  const total = (list: UnconfirmedClaim[]) => list.reduce((sum, claim) => sum + claim.amount, 0);
  const allChecked = approved.length === claims.length;

  const toggle = (formId: string) => setSucceeded(current => {
    const next = new Set(current);
    if (next.has(formId)) next.delete(formId); else next.add(formId);
    return next;
  });

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const outcomes: Record<string, ClaimOutcomeStatus> = {};
      for (const claim of claims) outcomes[claim.formId] = succeeded.has(claim.formId) ? 'approved' : 'rejected';
      await onConfirm(outcomes);
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新請款結果失敗，請稍後再試。');
      setSaving(false);
    }
  };

  const describe = (claim: UnconfirmedClaim) => [
    claim.projectName,
    claim.subProjectName,
    claim.installment ? `第 ${claim.installment} 期` : '',
  ].filter(Boolean).join('・');

  const summaryList = (list: UnconfirmedClaim[]) => (
    <ul className="mt-1 space-y-0.5 text-sm">
      {list.map(claim => (
        <li key={claim.formId} className="flex justify-between gap-3">
          <span className="truncate"><span className="font-mono text-xs">{claim.formId}</span>　{claim.vendorName}</span>
          <span className="shrink-0 tabular-nums">{formatCurrency(claim.amount)}</span>
        </li>
      ))}
    </ul>
  );

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="claim-confirmation-title"
      onCancel={event => {
        event.preventDefault();
        if (!saving) onLater();
      }}
      className="no-print fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
    >
      <div className="flex max-h-[calc(100dvh-1.5rem)] flex-col">
        <div className="border-b border-slate-200 p-4 sm:p-5">
          <h2 id="claim-confirmation-title" className="text-lg font-bold">
            {step === 'select' ? '確認前期請款結果' : '再次確認'}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {step === 'select'
              ? `${reason}以下請款單已送出，但尚未確認是否請款成功。請勾選「請款成功」的單；未勾選的會標記為退回，不再計入前期累計、期次與預算。`
              : '請核對以下結果，確定後才會寫入。'}
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
          {step === 'select' ? (
            <>
              <label className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={allChecked}
                  onChange={() => setSucceeded(allChecked ? new Set() : new Set(claims.map(claim => claim.formId)))}
                />
                全部請款成功（{approved.length}／{claims.length}）
              </label>
              <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                {claims.map(claim => {
                  const checked = succeeded.has(claim.formId);
                  return (
                    <li key={claim.formId}>
                      <label className={`flex cursor-pointer items-start gap-3 px-3 py-2.5 ${checked ? '' : 'bg-amber-50'}`}>
                        <input type="checkbox" className="mt-1 h-4 w-4" checked={checked} onChange={() => toggle(claim.formId)} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                            <span className="font-medium">{claim.vendorName || '（未填廠商）'}</span>
                            <span className="tabular-nums font-semibold">{formatCurrency(claim.amount)}</span>
                          </span>
                          <span className="block text-xs text-slate-600">
                            <span className="font-mono">{claim.formId}</span>　{claim.applyDate}　{describe(claim)}
                          </span>
                        </span>
                        <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-xs font-semibold ${checked ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>
                          {checked ? '成功' : '退回'}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <div className="space-y-4">
              <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                <h3 className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                  請款成功 {approved.length} 筆，共 {formatCurrency(total(approved)) || 0} 元
                </h3>
                {approved.length > 0 && summaryList(approved)}
              </section>
              <section className={`rounded-xl border p-3 ${rejected.length ? 'border-amber-300 bg-amber-50 text-amber-900' : 'border-slate-200 text-slate-600'}`}>
                <h3 className="flex items-center gap-1.5 font-semibold">
                  <Undo2 aria-hidden="true" className="h-4 w-4" />
                  退回 {rejected.length} 筆{rejected.length > 0 && `，共 ${formatCurrency(total(rejected))} 元`}
                </h3>
                {rejected.length > 0 && (
                  <>
                    {summaryList(rejected)}
                    <p className="mt-2 flex gap-1.5 text-xs">
                      <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      退回的單不再計入前期累計、期次與預算。之後要重新送出時，請從「開啟舊表單」打開原單修改後存檔，就會回到已送出。
                    </p>
                  </>
                )}
              </section>
            </div>
          )}
          {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 p-3 sm:px-5">
          {step === 'select' ? (
            <>
              <button type="button" onClick={onLater} className="min-h-10 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100">
                稍後再確認
              </button>
              <button type="button" onClick={() => setStep('review')} className="min-h-10 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800">
                下一步
              </button>
            </>
          ) : (
            <>
              <button type="button" disabled={saving} onClick={() => { setStep('select'); setError(''); }} className="min-h-10 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100 disabled:opacity-50">
                返回修改
              </button>
              <button type="button" disabled={saving} onClick={() => void submit()} className="flex min-h-10 items-center gap-1.5 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-50">
                {saving && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
                確定送出
              </button>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
};
