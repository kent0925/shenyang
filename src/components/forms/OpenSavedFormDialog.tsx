import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Clock, Loader2, Search, X } from 'lucide-react';
import type { FormRecord, FormType } from '../../models/backend';
import { getFormRecordTitle } from '../../services/formAdapters';
import { BackendApiError } from '../../services/backendClient';
import { backendStorageService } from '../../services/backendStorage';
import { readRecentForms, type SavedFormLink } from '../../services/recentForms';
import { getDatabaseYearOptions } from '../../utils/date';
import { DEFAULT_FILTER_STATE, filterFormRecords, sortFormRecords } from '../../utils/formRecordsFilter';

interface Props {
  initialType: FormType | 'all';
  databaseYears: number[];
  onOpenForm: (record: FormRecord, year: number) => boolean;
  onDismiss: () => void;
}

const PAGE_SIZE = 10;
const typeLabels: Record<FormType, string> = {
  seal_approval: '用印／簽呈',
  payment_request: '請款單',
};

export const OpenSavedFormDialog: React.FC<Props> = ({ initialType, databaseYears, onOpenForm, onDismiss }) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const onOpenFormRef = useRef(onOpenForm);
  const [recent] = useState(readRecentForms);
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [type, setType] = useState(initialType);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [records, setRecords] = useState<FormRecord[] | null>(null);
  const [listError, setListError] = useState('');
  const [retry, setRetry] = useState(0);
  const [opening, setOpening] = useState<SavedFormLink | null>(null);
  const [openError, setOpenError] = useState('');

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    searchRef.current?.focus();
    return () => dialog?.close();
  }, []);

  useLayoutEffect(() => {
    onOpenFormRef.current = onOpenForm;
  }, [onOpenForm]);

  useEffect(() => {
    let current = true;
    backendStorageService.listForms({ year, formType: type === 'all' ? undefined : type })
      .then(forms => {
        if (current) setRecords(sortFormRecords(forms, DEFAULT_FILTER_STATE.sortOption));
      })
      .catch(error => {
        if (current) setListError(error instanceof BackendApiError ? error.safeMessage : '無法載入表單清單，請稍後再試。');
      });
    return () => { current = false; };
  }, [year, type, retry]);

  const titles = useMemo(
    () => new Map(records?.map(record => [record.formId, getFormRecordTitle(record)])),
    [records],
  );
  const matches = useMemo(
    () => filterFormRecords(records ?? [], { ...DEFAULT_FILTER_STATE, searchQuery: query }, titles),
    [records, query, titles],
  );
  const visibleRecent = query.trim() ? [] : recent.filter(item => type === 'all' || item.formType === type);
  const listedForms = matches.filter(record => !visibleRecent.some(item => item.year === year && item.formId === record.formId));
  const yearOptions = getDatabaseYearOptions(databaseYears, year, ...recent.map(item => item.year));

  const resetList = () => {
    setRecords(null);
    setListError('');
    setOpenError('');
    setLimit(PAGE_SIZE);
  };

  const changeSearch = (value: string) => {
    setQuery(value);
    setOpenError('');
    setLimit(PAGE_SIZE);
    const idYear = Number(/^FRM-(\d{4})-\d+$/i.exec(value.trim())?.[1]);
    if (idYear >= 1900 && idYear <= 2100 && idYear !== year) {
      resetList();
      setYear(idYear);
    }
  };

  const openForm = async (item: SavedFormLink) => {
    const dialog = dialogRef.current;
    if (opening || !dialog?.open) return;
    setOpening(item);
    setOpenError('');
    try {
      const record = await backendStorageService.getForm({ formId: item.formId, year: item.year });
      if (!dialog.open) return;
      if (record.formId !== item.formId || record.formType !== item.formType) {
        throw new Error('表單資料與所選紀錄不符');
      }
      if (onOpenFormRef.current(record, item.year)) onDismiss();
    } catch (error) {
      if (dialog.open) setOpenError(error instanceof BackendApiError ? error.safeMessage : '無法開啟這筆表單，請稍後再試。');
    } finally {
      if (dialog.open) setOpening(null);
    }
  };

  const renderItem = (item: SavedFormLink, context?: string) => {
    const isOpening = opening?.formId === item.formId && opening.year === item.year;
    return (
      <li key={`${item.year}-${item.formId}`}>
        <button
          type="button"
          disabled={opening !== null}
          onClick={() => void openForm(item)}
          className="flex w-full items-center justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2.5 text-left enabled:hover:border-blue-300 enabled:hover:bg-blue-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60"
        >
          <span className="min-w-0">
            <span className="block truncate text-sm font-semibold text-slate-900">{item.title}</span>
            <span className="mt-0.5 block break-words text-xs leading-relaxed text-slate-600">
              {[item.formId, `${item.year} 年`, typeLabels[item.formType], context].filter(Boolean).join(' · ')}
            </span>
          </span>
          {isOpening
            ? <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-blue-600" />
            : <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500" />}
        </button>
      </li>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="open-saved-form-title"
      onCancel={event => {
        event.preventDefault();
        onDismiss();
      }}
      className="no-print fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
    >
      <div className="flex max-h-[calc(100dvh-1.5rem)] flex-col">
        <div className="space-y-3 border-b border-slate-200 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 id="open-saved-form-title" className="text-lg font-bold">開啟舊表單</h2>
            <button
              type="button"
              onClick={onDismiss}
              aria-label="關閉開啟舊表單"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100"
            >
              <X aria-hidden="true" className="h-5 w-5" />
            </button>
          </div>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              disabled={opening !== null}
              onChange={event => changeSearch(event.target.value)}
              placeholder="搜尋編號、主旨、專案或廠商"
              aria-label="搜尋舊表單"
              className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-base focus:border-blue-600 focus:outline-blue-600 sm:text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="min-w-0 text-xs font-medium text-slate-600">
              年度
              <select
                value={year}
                disabled={opening !== null}
                onChange={event => {
                  const selectedYear = Number(event.target.value);
                  if (selectedYear === year) return;
                  resetList();
                  setYear(selectedYear);
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-base text-slate-900 sm:text-sm"
              >
                {yearOptions.map(option => <option key={option} value={option}>{option} 年</option>)}
              </select>
            </label>
            <label className="min-w-0 text-xs font-medium text-slate-600">
              表單類型
              <select
                value={type}
                disabled={opening !== null}
                onChange={event => {
                  const selectedType = event.target.value as FormType | 'all';
                  if (selectedType === type) return;
                  resetList();
                  setType(selectedType);
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-base text-slate-900 sm:text-sm"
              >
                <option value="all">全部表單</option>
                <option value="seal_approval">{typeLabels.seal_approval}</option>
                <option value="payment_request">{typeLabels.payment_request}</option>
              </select>
            </label>
          </div>
          {openError && <p role="alert" className="text-sm text-red-700">{openError}</p>}
          {opening && <p role="status" className="text-sm text-blue-700">正在開啟 {opening.formId}…</p>}
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {visibleRecent.length > 0 && (
            <section aria-labelledby="recently-opened-forms-title">
              <h3 id="recently-opened-forms-title" className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-700">
                <Clock aria-hidden="true" className="h-4 w-4" />最近開啟
              </h3>
              <ul className="space-y-1.5">{visibleRecent.map(item => renderItem(item))}</ul>
            </section>
          )}
          <section aria-labelledby="saved-form-results-title">
            <h3 id="saved-form-results-title" className="mb-2 text-sm font-semibold text-slate-700">
              {year} 年{query.trim() ? '搜尋結果' : '表單'}
            </h3>
            {listError ? (
              <div className="text-sm text-red-700">
                <p role="alert">{listError}</p>
                <button type="button" onClick={() => {
                  resetList();
                  setRetry(attempt => attempt + 1);
                }} className="mt-2 font-semibold text-blue-700 underline">重新載入</button>
              </div>
            ) : !records ? (
              <p role="status" className="text-sm text-slate-600">正在載入表單…</p>
            ) : listedForms.length === 0 ? (
              <p role="status" className="text-sm text-slate-600">
                {query.trim() ? '找不到符合關鍵字的表單。' : matches.length ? '此年度的表單已列在最近開啟。' : '此年度沒有符合類型的表單。'}
              </p>
            ) : (
              <ul className="space-y-1.5">
                {listedForms.slice(0, limit).map(record => renderItem({
                  formId: record.formId,
                  formType: record.formType,
                  year,
                  title: titles.get(record.formId) ?? typeLabels[record.formType],
                }, [record.projectName, record.subProjectName, record.company].filter(Boolean).join(' · ')))}
              </ul>
            )}
            {listedForms.length > limit && (
              <button type="button" onClick={() => setLimit(count => count + PAGE_SIZE)} className="mt-2 w-full rounded-lg py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50">
                顯示更多表單
              </button>
            )}
          </section>
        </div>
      </div>
    </dialog>
  );
};
