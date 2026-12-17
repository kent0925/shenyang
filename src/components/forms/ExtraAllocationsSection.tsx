import React, { useEffect, useMemo, useState } from 'react';
import { Layers, Loader2, Plus, Trash2 } from 'lucide-react';
import { createEmptyPaymentAllocation, type PaymentAllocation, type PaymentRequestData } from '../../models/paymentRequest';
import type { BudgetItem, FormRecord, SubProject, Vendor } from '../../models/backend';
import { backendStorageService } from '../../services/backendStorage';
import { calculateBudgetUsage } from '../../services/budgetUsage';
import { getExtraAllocations, scopeForAllocation, findDuplicateAllocationIndexes } from '../../services/paymentAllocations';
import { hasPaymentHistoryScope, loadPaymentHistory, suggestNextInstallment } from '../../services/paymentHistory';
import { calculatePaymentAmounts, formatCurrency } from '../../utils/format';

interface Props {
  data: PaymentRequestData;
  onChange: React.Dispatch<React.SetStateAction<PaymentRequestData>>;
  errors: Record<string, string>;
  subProjects: SubProject[];
  vendors: Vendor[];
  currentYear: number;
  canLoadBudget: boolean;
  /** 已拆成每個分案一筆的同專案請款紀錄（供預算餘額計算）。 */
  expandedProjectForms: FormRecord[];
  currentFormId?: string;
  /** 新表單且未手動改期次時，自動帶入各分案下一期。 */
  suggestInstallment: boolean;
  onInstallmentManual: () => void;
  onOverBudgetChange: (isOver: boolean) => void;
  hideDetails: boolean;
}

const inputClass = 'w-full px-2.5 py-1.5 border border-slate-300 rounded text-sm focus:ring-2 focus:ring-blue-500 bg-white';

export const ExtraAllocationsSection: React.FC<Props> = ({
  data,
  onChange,
  errors,
  subProjects,
  vendors,
  currentYear,
  canLoadBudget,
  expandedProjectForms,
  currentFormId,
  suggestInstallment,
  onInstallmentManual,
  onOverBudgetChange,
  hideDetails,
}) => {
  const extras = getExtraAllocations(data);
  const hasExtras = extras.length > 0;
  const isBudgeted = data.budgetType !== 'unbudgeted';
  const [projectBudgetItems, setProjectBudgetItems] = useState<{ key: string; items?: BudgetItem[] }>();
  const [history, setHistory] = useState<{ key: string; forms?: FormRecord[] }>();

  // 其他分案的預算項目：讀取整個專案（不限分案）的預算項目。
  const budgetKey = `${currentYear}:${data.projectId}`;
  useEffect(() => {
    if (!hasExtras || !data.projectId || !canLoadBudget || !isBudgeted) return;
    let current = true;
    backendStorageService.listBudgetItems({ year: currentYear, projectId: data.projectId })
      .then(items => { if (current) setProjectBudgetItems({ key: budgetKey, items }); })
      .catch(() => { if (current) setProjectBudgetItems({ key: budgetKey }); });
    return () => { current = false; };
  }, [hasExtras, data.projectId, currentYear, canLoadBudget, isBudgeted, budgetKey]);
  const budgetItems = projectBudgetItems?.key === budgetKey ? projectBudgetItems.items : undefined;
  const isLoadingBudget = hasExtras && isBudgeted && canLoadBudget && Boolean(data.projectId) && projectBudgetItems?.key !== budgetKey;

  // 自動帶入每個其他分案的下一期。
  const historyKey = `${currentYear}:${data.projectId}`;
  const needsHistory = hasExtras && suggestInstallment && Boolean(data.projectId);
  useEffect(() => {
    if (!needsHistory) return;
    let current = true;
    loadPaymentHistory(currentYear, data.projectId)
      .then(forms => { if (current) setHistory({ key: historyKey, forms }); })
      .catch(() => { if (current) setHistory({ key: historyKey }); });
    return () => { current = false; };
  }, [needsHistory, currentYear, data.projectId, historyKey]);
  const historyForms = history?.key === historyKey ? history.forms : undefined;

  const suggestions = useMemo(() => {
    if (!needsHistory || !historyForms) return undefined;
    return extras.map(allocation => {
      const scoped = scopeForAllocation(data, allocation);
      return hasPaymentHistoryScope(scoped) ? suggestNextInstallment(scoped, historyForms) : '1';
    });
  }, [needsHistory, historyForms, data, extras]);
  const suggestionKey = suggestions?.join('|');
  useEffect(() => {
    if (!suggestions) return;
    onChange(previous => {
      const list = getExtraAllocations(previous);
      if (!suggestInstallment || list.length !== suggestions.length) return previous;
      if (list.every((item, index) => item.installment === suggestions[index])) return previous;
      return { ...previous, extraAllocations: list.map((item, index) => ({ ...item, installment: suggestions[index] })) };
    });
    // suggestionKey 代表建議期次內容；避免每次 render 都觸發
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionKey, suggestInstallment, onChange]);

  // 各分案預算使用
  const usages = useMemo(() => extras.map(allocation => {
    if (!isBudgeted || !allocation.budgetItemId || !budgetItems) return null;
    const item = budgetItems.find(b => b.budgetItemId === allocation.budgetItemId);
    if (!item) return null;
    return calculateBudgetUsage({
      budgetAmount: item.budgetAmount,
      terminatedAmount: item.terminatedAmount,
      forms: expandedProjectForms,
      selectedBudgetItemId: allocation.budgetItemId,
      currentFormId,
      currentAmount: allocation.currentAmount,
    });
  }), [extras, isBudgeted, budgetItems, expandedProjectForms, currentFormId]);
  const anyOver = usages.some(usage => usage?.isOverBudget);
  useEffect(() => { onOverBudgetChange(anyOver); }, [anyOver, onOverBudgetChange]);
  useEffect(() => () => onOverBudgetChange(false), [onOverBudgetChange]);

  const duplicateIndexes = findDuplicateAllocationIndexes(data);

  const updateAllocation = (index: number, updates: Partial<PaymentAllocation>) => {
    onChange(previous => {
      const list = getExtraAllocations(previous);
      return { ...previous, extraAllocations: list.map((item, i) => (i === index ? { ...item, ...updates } : item)) };
    });
  };

  const addAllocation = () => {
    onChange(previous => ({ ...previous, extraAllocations: [...getExtraAllocations(previous), createEmptyPaymentAllocation()] }));
  };

  const removeAllocation = (index: number) => {
    onChange(previous => ({ ...previous, extraAllocations: getExtraAllocations(previous).filter((_, i) => i !== index) }));
  };

  const projectSubProjects = subProjects.filter(s => s.projectId === data.projectId);

  return (
    <div className="mt-4 p-3 bg-white border border-slate-200 rounded-lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-indigo-600" />
          <p className="text-xs font-bold text-slate-700">
            {hasExtras ? `同一張單合併請款的其他分案（共 ${extras.length + 1} 個分案）` : '同一張單合併請款其他分案'}
          </p>
        </div>
        <button
          type="button"
          onClick={addAllocation}
          disabled={!data.projectId}
          className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50"
        >
          <Plus className="w-3.5 h-3.5" /> 新增分案
        </button>
      </div>
      {!hasExtras && (
        <p className="mt-1.5 text-xs text-slate-500">
          同一家廠商要一起請多個分案時使用。上方欄位是主分案；每個分案的期次、累計與預算各自計算，列印時主表填合計並附分案明細。
        </p>
      )}
      {hasExtras && (
        <p className="mt-1.5 text-xs text-slate-500">
          上方金額是主分案「{data.subProjectName || '未選分案'}」。列印時主表填所有分案合計，請款說明區附分案明細。
        </p>
      )}
      {errors.extraAllocations && <p className="mt-1.5 text-xs text-red-600">{errors.extraAllocations}</p>}

      <div className="mt-3 space-y-3">
        {extras.map((allocation, index) => {
          const usage = usages[index];
          const { payable } = calculatePaymentAmounts(allocation);
          const selectedBudget = budgetItems?.find(b => b.budgetItemId === allocation.budgetItemId);
          const vendorMismatch = Boolean(selectedBudget?.vendorId && data.vendorId && selectedBudget.vendorId !== data.vendorId);
          const assignedVendor = vendorMismatch ? vendors.find(v => v.vendorId === selectedBudget?.vendorId) : undefined;
          const itemsForSub = (budgetItems ?? []).filter(b =>
            b.subProjectId === allocation.subProjectId && (b.status === 'active' || b.budgetItemId === allocation.budgetItemId));
          const err = (field: string) => errors[`extraAllocations.${index}.${field}`];
          const label = `分案 ${index + 2}`;
          return (
            <div key={index} className="rounded-lg border border-indigo-100 bg-indigo-50/30 p-3" aria-label={label}>
              <div className="mb-2 flex items-center justify-between">
                <span className="text-xs font-bold text-indigo-800">{label}</span>
                <button
                  type="button"
                  onClick={() => removeAllocation(index)}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-red-600"
                  aria-label={`移除${label}`}
                >
                  <Trash2 className="w-3.5 h-3.5" /> 移除
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                <div className="md:col-span-4">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">分案 <span className="text-red-500">*</span></label>
                  <select
                    value={allocation.subProjectId}
                    onChange={(e) => {
                      const sid = e.target.value;
                      const matched = subProjects.find(s => s.subProjectId === sid);
                      updateAllocation(index, { subProjectId: sid, subProjectName: matched?.subProjectName || '', budgetItemId: '', budgetItemName: '', contractTotal: '' });
                    }}
                    className={inputClass}
                  >
                    <option value="">-- 請選擇分案 --</option>
                    {projectSubProjects.map(s => (
                      <option key={s.subProjectId} value={s.subProjectId}>{s.subProjectName}{s.status !== 'active' ? '（已結案）' : ''}</option>
                    ))}
                  </select>
                  {err('subProjectId') && <p className="text-xs text-red-500 mt-1">{err('subProjectId')}</p>}
                </div>

                {isBudgeted && (
                  <div className="md:col-span-5">
                    <label className="flex items-center justify-between text-xs font-semibold text-slate-700 mb-1">
                      <span>預算項目 <span className="text-red-500">*</span></span>
                      {isLoadingBudget && <Loader2 className="w-3 h-3 animate-spin text-blue-600" />}
                    </label>
                    <select
                      value={allocation.budgetItemId}
                      disabled={!allocation.subProjectId || isLoadingBudget}
                      onChange={(e) => {
                        const matched = budgetItems?.find(b => b.budgetItemId === e.target.value);
                        updateAllocation(index, {
                          budgetItemId: e.target.value,
                          budgetItemName: matched?.itemName || '',
                          contractTotal: matched?.budgetAmount !== undefined && matched?.budgetAmount !== null ? formatCurrency(matched.budgetAmount) : '',
                        });
                      }}
                      className={`${inputClass} disabled:bg-slate-100`}
                    >
                      <option value="">{allocation.subProjectId ? `-- 請選擇預算項目 (${itemsForSub.length} 項) --` : '-- 先選擇分案 --'}</option>
                      {itemsForSub.map(b => (
                        <option key={b.budgetItemId} value={b.budgetItemId}>
                          {b.itemName}（預算額: NT$ {formatCurrency(b.budgetAmount)}）{b.status === 'closed' ? ' [已結案]' : ''}
                        </option>
                      ))}
                    </select>
                    {err('budgetItemId') && <p className="text-xs text-red-500 mt-1">{err('budgetItemId')}</p>}
                    {vendorMismatch && (
                      <p className="text-xs text-amber-700 mt-1">此預算項目指定廠商為「{assignedVendor?.vendorName || selectedBudget?.vendorId}」，與本單受款人不同，存檔會被拒絕。</p>
                    )}
                  </div>
                )}

                <div className={isBudgeted ? 'md:col-span-3' : 'md:col-span-4'}>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">請款期次</label>
                  <input
                    type="text"
                    value={allocation.installment}
                    placeholder="例如 1"
                    onChange={(e) => {
                      onInstallmentManual();
                      updateAllocation(index, { installment: e.target.value });
                    }}
                    className={inputClass}
                  />
                </div>
              </div>

              {duplicateIndexes.includes(index) && (
                <p className="mt-2 text-xs text-red-600">這個分案{isBudgeted ? '與預算項目' : ''}已在本單其他列出現，請改選或移除。</p>
              )}

              <div className={`mt-3 grid gap-3 ${hideDetails ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`}>
                <div>
                  <label className="block mb-1 text-xs text-slate-600">(1) 請款／驗收／預付額 <span className="text-red-500">*</span></label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    aria-label={`${label} 請款額`}
                    value={allocation.currentAmount}
                    onChange={(e) => updateAllocation(index, { currentAmount: e.target.value })}
                    className={`${inputClass} font-mono text-right`}
                  />
                  {err('currentAmount') && <p className="text-xs text-red-500 mt-1">{err('currentAmount')}</p>}
                </div>
                <div className={hideDetails ? 'hidden' : ''}>
                  <label className="block mb-1 text-xs text-slate-600">(2) 保留金額</label>
                  <input type="text" placeholder="0" value={allocation.retentionAmount} onChange={(e) => updateAllocation(index, { retentionAmount: e.target.value })} className={`${inputClass} font-mono text-right`} />
                </div>
                <div className={hideDetails ? 'hidden' : ''}>
                  <label className="block mb-1 text-xs text-slate-600">(3) 預付款沖銷</label>
                  <input type="text" placeholder="0" value={allocation.advanceDeduction} onChange={(e) => updateAllocation(index, { advanceDeduction: e.target.value })} className={`${inputClass} font-mono text-right`} />
                </div>
                <div className={hideDetails ? 'hidden' : ''}>
                  <label className="block mb-1 text-xs text-slate-600">(4) 罰扣（折讓金額）</label>
                  <input type="text" placeholder="0" value={allocation.penaltyDiscount} onChange={(e) => updateAllocation(index, { penaltyDiscount: e.target.value })} className={`${inputClass} font-mono text-right`} />
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-700">本分案實付：<span className="font-mono font-semibold">NT$ {formatCurrency(payable)}</span></span>
                {usage && (
                  <span className={usage.isOverBudget ? 'font-semibold text-red-600' : 'text-emerald-700'}>
                    {usage.isOverBudget
                      ? `超出預算 NT$ ${formatCurrency(usage.overAmount)}`
                      : `請款後預算餘額 NT$ ${formatCurrency(usage.remainingAfterCurrent)}`}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
