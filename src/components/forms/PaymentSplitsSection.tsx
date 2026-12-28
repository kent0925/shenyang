import React from 'react';
import { FileText, Plus, Trash2 } from 'lucide-react';
import type { PaymentRequestData, PaymentSplit, PaymentSplitMethod } from '../../models/paymentRequest';
import {
  getPaymentSplits, isCheckMethod, PAYMENT_SPLIT_METHODS, summarizePaymentSplits, validatePaymentSplits,
} from '../../services/paymentSplits';
import { formatCurrency, parsePaymentAmount } from '../../utils/format';

interface Props {
  data: PaymentRequestData;
  onChange: React.Dispatch<React.SetStateAction<PaymentRequestData>>;
  errors: Record<string, string>;
  canAdd: boolean;
  /** 已存檔的表單才可由各次付款產生請款單 */
  onCreateRequest?: (index: number) => void;
}

const inputClass = 'w-full px-2.5 py-1.5 border border-slate-300 rounded text-sm focus:ring-2 focus:ring-blue-500 bg-white';

export const PaymentSplitsSection: React.FC<Props> = ({ data, onChange, errors, canAdd, onCreateRequest }) => {
  const splits = getPaymentSplits(data);
  const { payable, assigned, remaining } = summarizePaymentSplits(data);
  const liveErrors = validatePaymentSplits(data);
  // 存檔時才提示錯誤；修正後立即消失
  const err = (key: string) => (errors[key] ? liveErrors[key] : undefined);

  const setSplits = (update: (list: PaymentSplit[]) => PaymentSplit[]) =>
    onChange(previous => ({ ...previous, paymentSplits: update(getPaymentSplits(previous)) }));
  const updateSplit = (index: number, fields: Partial<PaymentSplit>) =>
    setSplits(list => list.map((item, i) => (i === index ? { ...item, ...fields } : item)));
  const setSpecial = (fields: Partial<PaymentRequestData['specialRequirements']>) =>
    onChange(previous => ({ ...previous, specialRequirements: { ...previous.specialRequirements, ...fields } }));

  return (
    <div className="mt-3 space-y-3 border-t border-slate-100 pt-3 sm:pl-6">
      <p className="text-xs text-slate-600">
        每次付款各填方式、事項、金額與到期日，合計須等於本期實付金額。列印時明細會印在請款說明區，表單的付款到期日填最早一筆。
        {onCreateRequest ? '「產生請款單」可印出單次付款的請款單，不會更改本單或增加請款金額。' : '存檔後可另外產生各次付款的請款單。'}
      </p>

      {splits.map((split, index) => {
        const label = `第 ${index + 1} 次付款`;
        const available = remaining + (parsePaymentAmount(split.amount) ?? 0);
        const amountError = err(`paymentSplits.${index}.amount`);
        const dateError = err(`paymentSplits.${index}.dueDate`);
        return (
          <div key={index} role="group" aria-label={label} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">{label}</span>
              <div className="flex items-center gap-3">
              {onCreateRequest && (
                <button
                  type="button"
                  aria-label={`產生${label}請款單`}
                  onClick={() => onCreateRequest(index)}
                  className="inline-flex items-center gap-1 rounded border border-blue-200 bg-white px-2 py-1 text-xs font-semibold text-blue-800 hover:bg-blue-50"
                >
                  <FileText className="h-3.5 w-3.5" /> 產生請款單
                </button>
              )}
              {splits.length > 2 && (
                <button
                  type="button"
                  aria-label={`移除${label}`}
                  onClick={() => setSplits(list => list.filter((_, i) => i !== index))}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" /> 移除
                </button>
              )}
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block text-xs text-slate-600">
                <span className="mb-1 block">付款方式</span>
                <select
                  value={split.method}
                  onChange={e => updateSplit(index, { method: e.target.value as PaymentSplitMethod })}
                  className={inputClass}
                >
                  {Object.entries(PAYMENT_SPLIT_METHODS).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
                </select>
              </label>
              <label className="block text-xs text-slate-600">
                <span className="mb-1 block">事項（選填）</span>
                <input
                  type="text"
                  maxLength={20}
                  placeholder="例如：訂金、完工尾款"
                  value={split.note ?? ''}
                  onChange={e => updateSplit(index, { note: e.target.value })}
                  className={inputClass}
                />
              </label>
              <div>
                <div className="mb-1 flex items-center justify-between text-xs text-slate-600">
                  <label htmlFor={`payment-split-amount-${index}`}>金額 <span className="text-red-500">*</span></label>
                  {remaining !== 0 && available > 0 && (
                    <button
                      type="button"
                      aria-label={`${label}填入剩餘金額`}
                      onClick={() => updateSplit(index, { amount: formatCurrency(available) })}
                      className="font-semibold text-blue-700 hover:underline"
                    >
                      填入剩餘
                    </button>
                  )}
                </div>
                <input
                  id={`payment-split-amount-${index}`}
                  type="text"
                  inputMode="decimal"
                  placeholder="0"
                  value={split.amount}
                  onChange={e => updateSplit(index, { amount: e.target.value })}
                  onBlur={() => updateSplit(index, { amount: formatCurrency(split.amount) || split.amount })}
                  className={`${inputClass} text-right font-mono`}
                />
                {amountError && <p className="mt-1 text-xs text-red-600">{amountError}</p>}
              </div>
              <label className="block text-xs text-slate-600">
                <span className="mb-1 block">到期日{split.method === 'postDatedCheck' && <span className="text-red-500"> *</span>}</span>
                <input
                  type="date"
                  value={split.dueDate}
                  onChange={e => updateSplit(index, { dueDate: e.target.value })}
                  className={inputClass}
                />
                {dateError && <span className="mt-1 block text-red-600">{dateError}</span>}
              </label>
            </div>
          </div>
        );
      })}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          disabled={!canAdd}
          onClick={() => setSplits(list => [...list, { method: 'wireTransfer', amount: '', dueDate: '' }])}
          className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
        >
          <Plus className="h-3.5 w-3.5" /> 新增一次付款
        </button>
        <p role="status" className={`text-xs ${remaining === 0 ? 'text-emerald-700' : 'font-semibold text-amber-700'}`}>
          合計 NT$ {formatCurrency(assigned)}／實付 NT$ {formatCurrency(payable)}
          {remaining === 0 ? '，金額相符' : remaining > 0 ? `，尚差 NT$ ${formatCurrency(remaining)}` : `，超出 NT$ ${formatCurrency(-remaining)}`}
        </p>
      </div>
      {err('paymentSplits') && <p className="text-xs text-red-600">{err('paymentSplits')}</p>}

      {splits.some(split => isCheckMethod(split.method)) && (
        <div className="flex flex-wrap gap-x-5 gap-y-2 border-t border-slate-100 pt-3 text-sm">
          <span className="text-xs font-semibold leading-5 text-slate-700">支票附加條件</span>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={data.specialRequirements.noCross} onChange={e => setSpecial({ noCross: e.target.checked })} />
            請勿劃線
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={data.specialRequirements.noEndorse} onChange={e => setSpecial({ noEndorse: e.target.checked })} />
            請勿禁止背書轉讓
          </label>
        </div>
      )}
    </div>
  );
};
