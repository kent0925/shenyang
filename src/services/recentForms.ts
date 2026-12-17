import type { FormRecord, FormType } from '../models/backend';
import { getFormRecordTitle } from './formAdapters';

const STORAGE_KEY = 'recently-opened-forms-v1';
const RECENT_LIMIT = 5;

export interface SavedFormLink {
  formId: string;
  year: number;
  formType: FormType;
  title: string;
}

function isSavedFormLink(value: unknown): value is SavedFormLink {
  if (!value || typeof value !== 'object') return false;
  const { formId, year, formType, title } = value as Partial<SavedFormLink>;
  return typeof formId === 'string' && formId.length > 0
    && typeof year === 'number' && Number.isInteger(year) && year >= 1900 && year < 2100
    && (formType === 'seal_approval' || formType === 'payment_request')
    && typeof title === 'string';
}

export function readRecentForms(): SavedFormLink[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(stored) ? stored.filter(isSavedFormLink).slice(0, RECENT_LIMIT) : [];
  } catch {
    return [];
  }
}

export function rememberOpenedForm(record: FormRecord, year: number) {
  const { formId, formType } = record;
  const recent = readRecentForms().filter(item => item.formId !== formId || item.year !== year);
  const opened = { formId, formType, year, title: getFormRecordTitle(record) };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([opened, ...recent].slice(0, RECENT_LIMIT)));
  } catch {
    // 表單已開啟，瀏覽器可能停用了本機儲存。
  }
}
