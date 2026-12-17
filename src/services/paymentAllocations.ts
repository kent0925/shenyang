/**
 * src/services/paymentAllocations.ts - 一張請款單合併多個分案的共用計算
 *
 * 資料結構：
 * - 主分案 = PaymentRequestData 頂層欄位（subProjectId、budgetItemId、installment、金額…）
 * - 其他分案 = data.extraAllocations[]
 *
 * 後端 FormRecord 仍是一筆：subProjectId / budgetItemId 存主分案，amount 存全部分案 (1) 的合計。
 * 預算、累計、期次、報表等「依分案或預算項目」計算的地方，先用 expandPaymentRecords 拆成每個分案一筆。
 */

import type { FormRecord } from '../models/backend';
import type { PaymentAllocation, PaymentRequestData } from '../models/paymentRequest';
import { calculatePaymentAmounts, parsePaymentAmount, type PaymentAmounts } from '../utils/format';

/** 前期累計；多分案時 allocations[i] 對應 allocationsOf(data)[i]。 */
export type PaymentPrevious = PaymentAmounts & { allocations?: PaymentAmounts[] };

const AMOUNT_FIELDS = ['currentAmount', 'retentionAmount', 'advanceDeduction', 'penaltyDiscount'] as const;

export function getExtraAllocations(data: Pick<PaymentRequestData, 'extraAllocations'>): PaymentAllocation[] {
  return Array.isArray(data.extraAllocations) ? data.extraAllocations.filter(item => item && typeof item === 'object') : [];
}

export function hasMultipleAllocations(data: Pick<PaymentRequestData, 'extraAllocations'>): boolean {
  return getExtraAllocations(data).length > 0;
}

export function mainAllocationOf(data: PaymentRequestData): PaymentAllocation {
  return {
    subProjectId: data.subProjectId || '',
    subProjectName: data.subProjectName || '',
    budgetItemId: data.budgetType === 'unbudgeted' ? '' : data.budgetItemId || '',
    budgetItemName: data.budgetType === 'unbudgeted' ? '' : data.budgetItemName || '',
    contractTotal: data.contractTotal || '',
    installment: data.installment || '',
    currentAmount: data.currentAmount || '',
    retentionAmount: data.retentionAmount || '',
    advanceDeduction: data.advanceDeduction || '',
    penaltyDiscount: data.penaltyDiscount || '',
  };
}

/** 主分案在前，其他分案依序在後。 */
export function allocationsOf(data: PaymentRequestData): PaymentAllocation[] {
  return [mainAllocationOf(data), ...getExtraAllocations(data)];
}

/** 把某個分案視為一張單一分案的請款單，供既有的期次／累計／重複檢查邏輯使用。 */
export function scopeForAllocation(data: PaymentRequestData, allocation: PaymentAllocation): PaymentRequestData {
  const scoped: PaymentRequestData = { ...data, ...allocation, extraAllocations: undefined };
  if (data.budgetType === 'unbudgeted') {
    scoped.budgetItemId = '';
    scoped.budgetItemName = '';
  }
  return scoped;
}

/** 把各分案的期次寫回請款單（index 0 = 主分案）。 */
export function withAllocationInstallments(data: PaymentRequestData, installments: string[]): PaymentRequestData {
  const extras = getExtraAllocations(data);
  const main = installments[0] ?? data.installment;
  const changed = main !== data.installment || extras.some((item, index) => (installments[index + 1] ?? item.installment) !== item.installment);
  if (!changed) return data;
  return {
    ...data,
    installment: main,
    ...(extras.length ? { extraAllocations: extras.map((item, index) => ({ ...item, installment: installments[index + 1] ?? item.installment })) } : {}),
  };
}

function sumField(allocations: PaymentAllocation[], field: keyof PaymentAllocation): string {
  let total = 0;
  let hasValue = false;
  for (const allocation of allocations) {
    const value = parsePaymentAmount(allocation[field]);
    if (value === null) continue;
    total += value;
    hasValue = true;
  }
  return hasValue ? String(total) : '';
}

export const MULTI_ALLOCATION_INSTALLMENT_LABEL = '見明細';

/**
 * 列印／Excel 用：主表的金額欄位填所有分案的合計。
 * 單一分案時原樣回傳。
 */
export function combinePaymentAllocations(data: PaymentRequestData): PaymentRequestData {
  if (!hasMultipleAllocations(data)) return data;
  const allocations = allocationsOf(data);
  const combined: PaymentRequestData = {
    ...data,
    installment: MULTI_ALLOCATION_INSTALLMENT_LABEL,
    contractTotal: sumField(allocations, 'contractTotal'),
  };
  for (const field of AMOUNT_FIELDS) combined[field] = sumField(allocations, field);
  return combined;
}

/** 所有分案 (1) 請款額合計；存檔時寫入 FormRecord.amount。 */
export function totalCurrentAmount(data: PaymentRequestData): string {
  return hasMultipleAllocations(data) ? sumField(allocationsOf(data), 'currentAmount') : data.currentAmount;
}

export interface AllocationSummaryRow {
  allocation: PaymentAllocation;
  current: PaymentAmounts & { payable: number };
  cumulative: PaymentAmounts & { payable: number };
}

/** 列印明細表用：每個分案的本期與截至本期累計。 */
export function summarizeAllocations(data: PaymentRequestData, previous?: PaymentPrevious): AllocationSummaryRow[] {
  return allocationsOf(data).map((allocation, index) => ({
    allocation,
    current: calculatePaymentAmounts(allocation),
    cumulative: calculatePaymentAmounts(allocation, previous?.allocations?.[index]),
  }));
}

/** 請款說明區最上方的分案明細行數（表頭 1 行 + 每個分案 1 行）；單一分案為 0。 */
export function allocationDetailLineCount(data: PaymentRequestData): number {
  return hasMultipleAllocations(data) ? allocationsOf(data).length + 1 : 0;
}

function plainAmount(value: number): string {
  return value.toLocaleString('zh-TW');
}

/** Excel 用的分案明細文字行（與預覽明細表同欄位）。 */
export function allocationDetailLines(data: PaymentRequestData, previous?: PaymentPrevious): string[] {
  if (!hasMultipleAllocations(data)) return [];
  const rows = summarizeAllocations(data, previous).map(({ allocation, current, cumulative }) => [
    allocation.subProjectName || '—',
    allocation.budgetItemName || (data.budgetType === 'unbudgeted' ? '無預算' : '—'),
    '第 ' + (allocation.installment || '—') + ' 期',
    '本期請款 ' + plainAmount(current.claim),
    '本期實付 ' + plainAmount(current.payable),
    '累計請款 ' + plainAmount(cumulative.claim),
  ].join('｜'));
  return ['【分案明細】分案｜預算項目｜期次｜本期請款｜本期實付｜累計請款', ...rows];
}

export function addPaymentAmounts(list: Array<PaymentAmounts | undefined>): PaymentAmounts {
  const total: PaymentAmounts = { claim: 0, retention: 0, advance: 0, penalty: 0 };
  for (const item of list) {
    if (!item) continue;
    total.claim += item.claim;
    total.retention += item.retention;
    total.advance += item.advance;
    total.penalty += item.penalty;
  }
  return total;
}

function readPayload(record: FormRecord): Record<string, any> | undefined {
  try {
    const raw = typeof record.payloadJson === 'string' ? JSON.parse(record.payloadJson) : record.payloadJson;
    return raw && typeof raw === 'object' ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 把合併多分案的請款單拆成「每個分案一筆」的虛擬紀錄（formId 相同）。
 * 每筆的 subProjectId / budgetItemId / amount 與 payloadJson 內的期次、金額都換成該分案的值。
 * 非請款單或單一分案的紀錄原樣保留。
 */
export function expandPaymentRecords<T extends FormRecord>(forms: T[]): T[] {
  const result: T[] = [];
  for (const form of forms) {
    if (form?.formType !== 'payment_request') {
      result.push(form);
      continue;
    }
    const payload = readPayload(form);
    const extras = payload ? getExtraAllocations(payload) : [];
    if (!payload || extras.length === 0) {
      result.push(form);
      continue;
    }

    const { extraAllocations: _ignored, ...base } = payload;
    result.push({
      ...form,
      amount: parsePaymentAmount(payload.currentAmount) ?? 0,
      payloadJson: JSON.stringify(base),
      parsedPayload: undefined,
    });
    for (const allocation of extras) {
      const budgetItemId = base.budgetType === 'unbudgeted' ? '' : allocation.budgetItemId || '';
      result.push({
        ...form,
        subProjectId: allocation.subProjectId || '',
        subProjectName: allocation.subProjectName || '',
        budgetItemId,
        amount: parsePaymentAmount(allocation.currentAmount) ?? 0,
        payloadJson: JSON.stringify({ ...base, ...allocation, budgetItemId }),
        parsedPayload: undefined,
      });
    }
  }
  return result;
}

/** 這張請款單是否包含指定分案（主分案或其他分案）。 */
export function recordIncludesSubProject(form: FormRecord, subProjectId: string): boolean {
  if (String(form.subProjectId || '') === subProjectId) return true;
  if (form.formType !== 'payment_request') return false;
  const payload = readPayload(form);
  return Boolean(payload && getExtraAllocations(payload).some(item => item.subProjectId === subProjectId));
}

/** 這張請款單是否包含指定預算項目（主分案或其他分案）。 */
export function recordIncludesBudgetItem(form: FormRecord, budgetItemId: string): boolean {
  if (String(form.budgetItemId || '') === budgetItemId) return true;
  if (form.formType !== 'payment_request') return false;
  const payload = readPayload(form);
  return Boolean(payload && getExtraAllocations(payload).some(item => item.budgetItemId === budgetItemId));
}

/** 同一張單內不可重複同一個「分案＋預算項目」組合。回傳重複的 extra index（0 起算）。 */
export function findDuplicateAllocationIndexes(data: PaymentRequestData): number[] {
  const seen = new Set<string>();
  const duplicates: number[] = [];
  allocationsOf(data).forEach((allocation, index) => {
    if (!allocation.subProjectId) return;
    const key = `${allocation.subProjectId}::${data.budgetType === 'unbudgeted' ? '' : allocation.budgetItemId}`;
    if (seen.has(key) && index > 0) duplicates.push(index - 1);
    seen.add(key);
  });
  return duplicates;
}
