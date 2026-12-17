import type { BudgetItem, FormRecord } from '../models/backend';
import type { PaymentRequestData } from '../models/paymentRequest';
import { calculatePaymentAmounts, parsePaymentAmount, type PaymentAmounts } from '../utils/format';
import { backendStorageService } from './backendStorage';
import { getEffectiveBudget } from './budgetUsage';
import { extractYearFromDate, getFormStorageYear } from './formAdapters';
import {
  addPaymentAmounts,
  allocationsOf,
  expandPaymentRecords,
  hasMultipleAllocations,
  scopeForAllocation,
  withAllocationInstallments,
  type PaymentPrevious,
} from './paymentAllocations';

const FILED_PAYMENT_STATUSES = new Set(['submitted', 'approved', 'paid']);

function normalize(value: string | undefined): string {
  return String(value ?? '').normalize('NFKC').trim();
}

function sameEntity(id: string | undefined, name: string, otherId: string | undefined, otherName: string): boolean {
  const left = normalize(id);
  const right = normalize(otherId);
  return left && right ? left === right : Boolean(normalize(name) && normalize(name) === normalize(otherName));
}

function installmentNumber(value: string | undefined): number | undefined {
  const match = normalize(value).match(/^(?:第\s*)?([0-9]+|[一二三四五六七八九十]+)\s*(?:期)?$/);
  if (!match) return undefined;
  const label = match[1];
  const digits = '零一二三四五六七八九';
  if (/^\d+$/.test(label)) {
    const number = Number(label);
    return Number.isSafeInteger(number) && number > 0 ? number : undefined;
  }
  if (label.length === 1 && label !== '十') return digits.indexOf(label);
  if (!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(label)) return undefined;
  const [tens, units] = label.split('十');
  return (tens ? digits.indexOf(tens) : 1) * 10 + (units ? digits.indexOf(units) : 0);
}

function readSnapshot(record: FormRecord): Partial<PaymentRequestData> {
  try {
    const raw = typeof record.payloadJson === 'string' ? JSON.parse(record.payloadJson) : record.payloadJson;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function summarizeBudgetClaims(
  budget: Pick<BudgetItem, 'budgetItemId' | 'budgetAmount' | 'terminatedAmount'>,
  forms: FormRecord[]
) {
  const installments = new Set<string | number>();
  let claimedAmount = 0;
  let retentionAmount = 0;
  let missingInstallmentCount = 0;

  for (const form of expandPaymentRecords(forms)) {
    if (form.formType !== 'payment_request' || form.budgetItemId !== budget.budgetItemId) continue;
    if (!FILED_PAYMENT_STATUSES.has(normalize(form.status).toLowerCase())) continue;

    const snapshot = readSnapshot(form);
    const installment = installmentNumber(snapshot.installment) ?? normalize(snapshot.installment);
    if (installment === '') {
      missingInstallmentCount++;
    } else {
      installments.add(installment);
    }
    claimedAmount += parsePaymentAmount(form.amount) ?? parsePaymentAmount(snapshot.currentAmount) ?? 0;
    retentionAmount += parsePaymentAmount(snapshot.retentionAmount) ?? 0;
  }

  const effectiveBudget = getEffectiveBudget(budget.budgetAmount, budget.terminatedAmount);
  return {
    installmentCount: installments.size,
    claimedAmount,
    remainingBudget: effectiveBudget - claimedAmount,
    retentionAmount,
    missingInstallmentCount,
  };
}

export function hasPaymentHistoryScope(data: PaymentRequestData): boolean {
  return Boolean(
    normalize(data.company) &&
    (normalize(data.projectId) || normalize(data.project)) &&
    (normalize(data.vendorId) || normalize(data.vendor)) &&
    (normalize(data.budgetItemId) || normalize(data.contractNumber))
  );
}

function* relatedPaymentSnapshots(data: PaymentRequestData, forms: FormRecord[], currentFormId?: string) {
  for (const form of expandPaymentRecords(forms)) {
    if (form.formType !== 'payment_request' || form.formId === currentFormId) continue;
    if (!FILED_PAYMENT_STATUSES.has(normalize(form.status).toLowerCase())) continue;

    const snapshot = readSnapshot(form);
    if (normalize(form.company || snapshot.company) !== normalize(data.company)) continue;
    if (!sameEntity(data.projectId, data.project, form.projectId || snapshot.projectId, form.projectName || snapshot.project || '')) continue;
    if (!sameEntity(data.vendorId, data.vendor, form.vendorId || snapshot.vendorId, form.vendorName || snapshot.vendor || '')) continue;
    const subProject = form.subProjectId || snapshot.subProjectId;
    if (data.subProjectId && subProject && data.subProjectId !== subProject) continue;

    yield { form, snapshot };
  }
}

function* matchingPaymentSnapshots(data: PaymentRequestData, forms: FormRecord[], currentFormId?: string) {
  const budget = normalize(data.budgetItemId);
  const contract = normalize(data.contractNumber);

  for (const { form, snapshot } of relatedPaymentSnapshots(data, forms, currentFormId)) {
    const previousContract = normalize(snapshot.contractNumber);
    if (budget) {
      if (budget !== normalize(form.budgetItemId || snapshot.budgetItemId)) continue;
      if (contract && previousContract && contract !== previousContract) continue;
    } else if (contract !== previousContract) {
      continue;
    }

    yield { form, snapshot };
  }
}

export function hasHistoricalClaimScope(data: PaymentRequestData): boolean {
  if (hasMultipleAllocations(data)) {
    return allocationsOf(data).every(allocation => hasSingleHistoricalClaimScope(scopeForAllocation(data, allocation)));
  }
  return hasSingleHistoricalClaimScope(data);
}

function hasSingleHistoricalClaimScope(data: PaymentRequestData): boolean {
  return Boolean(normalize(data.company) && normalize(data.projectId) && normalize(data.subProjectId) &&
    (normalize(data.vendorId) || normalize(data.vendor)) &&
    (data.budgetType === 'unbudgeted' || normalize(data.budgetItemId)));
}

function normalizeApplicationDate(value?: string): string {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T ])/.exec(normalize(value));
  return match ? `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}` : '';
}

type DuplicateClaim = { formId: string; applyDate: string; sameDate: boolean; sameInstallment: boolean };

export function findDuplicateHistoricalClaims(data: PaymentRequestData, forms: FormRecord[]): DuplicateClaim[] {
  if (!hasMultipleAllocations(data)) return findSingleDuplicateHistoricalClaims(data, forms);
  const merged = new Map<string, DuplicateClaim>();
  for (const allocation of allocationsOf(data)) {
    for (const match of findSingleDuplicateHistoricalClaims(scopeForAllocation(data, allocation), forms)) {
      const existing = merged.get(match.formId);
      merged.set(match.formId, existing
        ? { ...existing, sameDate: existing.sameDate || match.sameDate, sameInstallment: existing.sameInstallment || match.sameInstallment }
        : match);
    }
  }
  return [...merged.values()];
}

function findSingleDuplicateHistoricalClaims(data: PaymentRequestData, forms: FormRecord[]): DuplicateClaim[] {
  const applicationDate = normalizeApplicationDate(data.applyDate);
  const installment = installmentNumber(data.installment) ?? normalize(data.installment).replace(/\s+/g, '');
  if ((!applicationDate && installment === '') || !hasSingleHistoricalClaimScope(data)) return [];

  const budget = normalize(data.budgetItemId);
  const contract = normalize(data.contractNumber);
  const subProject = normalize(data.subProjectId);
  const matches: DuplicateClaim[] = [];
  for (const { form, snapshot } of relatedPaymentSnapshots(data, forms)) {
    const existingBudget = normalize(form.budgetItemId || snapshot.budgetItemId);
    const existingContract = normalize(snapshot.contractNumber);
    const sameBudget = budget && budget === existingBudget;
    const sameContract = contract && contract === existingContract;
    const sameUnbudgetedScope = !budget && !contract && !existingBudget && !existingContract &&
      subProject === normalize(form.subProjectId || snapshot.subProjectId);
    if (!sameBudget && !sameContract && !sameUnbudgetedScope) continue;

    const applyDate = normalizeApplicationDate(snapshot.applyDate);
    const existingInstallment = installmentNumber(snapshot.installment) ?? normalize(snapshot.installment).replace(/\s+/g, '');
    const sameDate = Boolean(applicationDate) && applicationDate === applyDate;
    const sameInstallment = installment !== '' && installment === existingInstallment;
    if (sameDate || sameInstallment) {
      matches.push({ formId: form.formId, applyDate, sameDate, sameInstallment });
    }
  }
  return matches;
}

export function suggestNextInstallment(data: PaymentRequestData, forms: FormRecord[]): string {
  let latest = 0;
  for (const { snapshot } of matchingPaymentSnapshots(data, forms)) {
    const number = installmentNumber(snapshot.installment);
    if (number !== undefined) latest = Math.max(latest, number);
  }
  return String(latest + 1);
}

/** 每個分案各自建議下一期（index 0 = 主分案）；缺少比對範圍的分案回傳 '1'。 */
export function suggestAllocationInstallments(data: PaymentRequestData, forms: FormRecord[]): string[] {
  return allocationsOf(data).map(allocation => {
    const scoped = scopeForAllocation(data, allocation);
    return hasPaymentHistoryScope(scoped) ? suggestNextInstallment(scoped, forms) : '1';
  });
}

export function sumPreviousPayments(
  data: PaymentRequestData,
  forms: FormRecord[],
  currentFormId?: string
): PaymentAmounts {
  const total: PaymentAmounts = { claim: 0, retention: 0, advance: 0, penalty: 0 };
  const currentInstallment = installmentNumber(data.installment);
  if (!hasPaymentHistoryScope(data) || currentInstallment === 1) return total;
  const currentDate = normalize(data.applyDate).slice(0, 10);

  for (const { form, snapshot } of matchingPaymentSnapshots(data, forms, currentFormId)) {
    const previousInstallment = installmentNumber(snapshot.installment);
    const previousDate = normalize(snapshot.applyDate || form.createdAt).slice(0, 10);
    if (currentInstallment && previousInstallment) {
      if (previousInstallment >= currentInstallment) continue;
    } else if (!previousDate || !currentDate || previousDate >= currentDate) {
      continue;
    }

    const amounts = calculatePaymentAmounts({
      currentAmount: snapshot.currentAmount ?? String(form.amount ?? ''),
      retentionAmount: snapshot.retentionAmount ?? '',
      advanceDeduction: snapshot.advanceDeduction ?? '',
      penaltyDiscount: snapshot.penaltyDiscount ?? '',
    });
    total.claim += amounts.claim;
    total.retention += amounts.retention;
    total.advance += amounts.advance;
    total.penalty += amounts.penalty;
  }

  return total;
}

export function loadPaymentHistory(year: number, projectId?: string): Promise<FormRecord[]> {
  return backendStorageService.listForms({
    formType: 'payment_request',
    year,
    projectId: projectId || undefined,
    includePreviousYears: true,
  });
}

export async function preparePaymentHistory(
  data: PaymentRequestData,
  currentFormId?: string,
  useSuggestedInstallment = false
): Promise<{ data: PaymentRequestData; previous?: PaymentPrevious }> {
  const scopes = allocationsOf(data).map(allocation => scopeForAllocation(data, allocation));
  const needsHistory = scopes.some(scope =>
    hasPaymentHistoryScope(scope) && (useSuggestedInstallment || installmentNumber(scope.installment) !== 1));
  if (!needsHistory) {
    return { data };
  }

  const year = Math.max(extractYearFromDate(data.applyDate), getFormStorageYear(data.applyDate, currentFormId));
  const forms = await loadPaymentHistory(year, data.projectId);
  if (!hasMultipleAllocations(data)) {
    const installment = useSuggestedInstallment ? suggestNextInstallment(data, forms) : data.installment;
    const preparedData = installment === data.installment ? data : { ...data, installment };
    return { data: preparedData, previous: sumPreviousPayments(preparedData, forms, currentFormId) };
  }

  const preparedData = useSuggestedInstallment
    ? withAllocationInstallments(data, suggestAllocationInstallments(data, forms))
    : data;
  const allocations = allocationsOf(preparedData).map(allocation =>
    sumPreviousPayments(scopeForAllocation(preparedData, allocation), forms, currentFormId));
  return { data: preparedData, previous: { ...addPaymentAmounts(allocations), allocations } };
}
