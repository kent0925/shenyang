/**
 * src/services/paymentSplits.ts - 一次請款分次付款
 *
 * 分次付款只描述「實付金額如何支付」，不影響請款額、期次、累計與預算。
 * data.paymentSplits 為空或未定義＝一次付清，沿用 specialRequirements 與 dueDate。
 */

import type { PaymentRequestData, PaymentSplit, PaymentSplitMethod } from '../models/paymentRequest';
import { parseDateParts } from '../utils/date';
import { calculatePaymentAmounts, formatCurrency, parsePaymentAmount } from '../utils/format';
import { addPaymentAmounts, allocationsOf, combinePaymentAllocations, hasMultipleAllocations, type PaymentPrevious } from './paymentAllocations';

export const PAYMENT_SPLIT_METHODS: Record<PaymentSplitMethod, string> = {
  wireTransfer: '匯款',
  cashiersCheck: '銀行本票／台銀支票',
  postDatedCheck: '遠期支票',
  offsetBorrowing: '沖銷借支款',
};

export function getPaymentSplits(data: { paymentSplits?: unknown }): PaymentSplit[] {
  if (!Array.isArray(data.paymentSplits)) return [];
  return data.paymentSplits
    .filter(item => item && typeof item === 'object')
    .map(item => ({
      method: Object.prototype.hasOwnProperty.call(PAYMENT_SPLIT_METHODS, item.method) ? item.method : 'wireTransfer',
      ...(item.note ? { note: String(item.note) } : {}),
      amount: String(item.amount ?? ''),
      dueDate: String(item.dueDate ?? ''),
    }));
}

export function isCheckMethod(method: PaymentSplitMethod): boolean {
  return method === 'cashiersCheck' || method === 'postDatedCheck';
}

/** 以「分」計算，避免小數加總誤差。 */
const toCents = (value: number) => Math.round(value * 100);

/** 實付金額（全部分案合計）、已分配金額，以及尚未分配的差額（負數＝超出）。 */
export function summarizePaymentSplits(data: PaymentRequestData) {
  const payable = allocationsOf(data).reduce((sum, item) => sum + toCents(calculatePaymentAmounts(item).payable), 0);
  const assigned = getPaymentSplits(data).reduce((sum, item) => sum + toCents(parsePaymentAmount(item.amount) ?? 0), 0);
  return { payable: payable / 100, assigned: assigned / 100, remaining: (payable - assigned) / 100 };
}

export function validatePaymentSplits(data: PaymentRequestData): Record<string, string> {
  const splits = getPaymentSplits(data);
  const errors: Record<string, string> = {};
  if (!splits.length) return errors;

  splits.forEach((split, index) => {
    if ((parsePaymentAmount(split.amount) ?? 0) <= 0) {
      errors[`paymentSplits.${index}.amount`] = `請填寫第 ${index + 1} 次付款金額（須大於 0）`;
    }
    if (split.method === 'postDatedCheck' && !split.dueDate) {
      errors[`paymentSplits.${index}.dueDate`] = `請填寫第 ${index + 1} 次付款的遠期支票到期日`;
    }
  });
  const { payable, assigned, remaining } = summarizePaymentSplits(data);
  if (splits.length < 2) {
    errors.paymentSplits = '分次付款至少需要 2 次；若一次付清，請改選其他付款方式';
  } else if (remaining !== 0) {
    errors.paymentSplits = `分次付款合計 NT$ ${formatCurrency(assigned)} 須等於實付金額 NT$ ${formatCurrency(payable)}`;
  }
  return errors;
}

/**
 * 列印／Excel 用：勾選所有用到的付款方式，付款到期日填最早一筆。
 * 遠期支票只有一張時才填表單上的兌現日期；多張時以明細為準。
 */
export function applyPaymentSplits(data: PaymentRequestData): PaymentRequestData {
  const splits = getPaymentSplits(data);
  if (!splits.length) return data;
  const uses = (method: PaymentSplitMethod) => splits.some(split => split.method === method);
  const hasCheck = splits.some(split => isCheckMethod(split.method));
  const postDated = splits.filter(split => split.method === 'postDatedCheck');
  const singleDate = postDated.length === 1 ? postDated[0].dueDate : '';
  return {
    ...data,
    dueDate: splits.map(split => split.dueDate).filter(Boolean).sort()[0] ?? '',
    specialRequirements: {
      ...data.specialRequirements,
      noCross: hasCheck && data.specialRequirements.noCross,
      noEndorse: hasCheck && data.specialRequirements.noEndorse,
      wireTransfer: uses('wireTransfer'),
      cashiersCheck: uses('cashiersCheck'),
      postDatedCheck: uses('postDatedCheck'),
      offsetBorrowing: uses('offsetBorrowing'),
      postDatedDate: singleDate,
      chequeTimingMode: singleDate ? 'date' : undefined,
      chequeDays: undefined,
    },
  };
}

export interface PaymentSplitRow {
  label: string;
  method: string;
  note: string;
  amount: string;
  dueDate: string;
}

export function paymentSplitRows(data: PaymentRequestData): PaymentSplitRow[] {
  return getPaymentSplits(data).map((split, index) => {
    const date = parseDateParts(split.dueDate);
    return {
      label: `第 ${index + 1} 次`,
      method: PAYMENT_SPLIT_METHODS[split.method],
      note: (split.note ?? '').trim(),
      amount: formatCurrency(split.amount) || '0',
      dueDate: date ? `${date.rocYear}/${date.month}/${date.day}` : '—',
    };
  });
}

/**
 * 由已存檔的請款單產生「第 N 次付款」的請款單，僅供列印。
 * 原單已請足全額，因此本期只列該次付款金額，累計則為原單前期累計加上到該次為止的付款，不會重複計算。
 */
export function buildSplitRequest(
  source: PaymentRequestData,
  index: number,
  sourceFormId: string,
  previous?: PaymentPrevious,
): { data: PaymentRequestData; previous: PaymentPrevious } {
  const splits = getPaymentSplits(source);
  const split = splits[index];
  if (!split) throw new Error('找不到這次付款的明細');

  const combined = combinePaymentAllocations(source);
  const total = calculatePaymentAmounts(combined);
  const amount = parsePaymentAmount(split.amount) ?? 0;
  const later = splits.slice(index + 1).reduce((sum, item) => sum + toCents(parsePaymentAmount(item.amount) ?? 0), 0) / 100;
  const base = addPaymentAmounts([previous, total]);
  const applyDate = parseDateParts(source.applyDate);
  const dateText = applyDate ? `${applyDate.rocYear}/${applyDate.month}/${applyDate.day} 申請，` : '';
  const note = split.note?.trim();

  return {
    data: {
      ...applyPaymentSplits({ ...combined, paymentSplits: [split] }),
      installment: hasMultipleAllocations(source) ? '見原單' : source.installment,
      extraAllocations: undefined,
      paymentSplits: undefined,
      currentAmount: split.amount,
      retentionAmount: '',
      advanceDeduction: '',
      penaltyDiscount: '',
      description: [
        `1.依原請款單 ${sourceFormId}（${dateText}實付總額 ${formatCurrency(total.payable)} 元，分 ${splits.length} 次付款）辦理。`,
        `2.本次申請第 ${index + 1} 次付款${note ? `（${note}）` : ''}，計新台幣 ${formatCurrency(amount)} 元整。`,
        '3.檢附原請款單影本。',
      ].join('\n'),
    },
    previous: { ...base, claim: (toCents(base.claim) - toCents(amount) - toCents(later)) / 100 },
  };
}

/** 請款說明區的分次付款明細行數（表頭 1 行 + 每次 1 行）。 */
export function paymentSplitLineCount(data: PaymentRequestData): number {
  const count = getPaymentSplits(data).length;
  return count ? count + 1 : 0;
}

/** Excel 用的分次付款明細文字行（與預覽同欄位）。 */
export function paymentSplitLines(data: PaymentRequestData): string[] {
  const rows = paymentSplitRows(data);
  if (!rows.length) return [];
  // 全部都沒填事項時不印該欄
  const hasNote = rows.some(row => row.note);
  return [
    `【分次付款】次別｜付款方式｜${hasNote ? '事項｜' : ''}金額｜到期日`,
    ...rows.map(row => [row.label, row.method, ...(hasNote ? [row.note || '—'] : []), row.amount, row.dueDate].join('｜')),
  ];
}
