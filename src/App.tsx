import React, { useState, useRef, useCallback, useEffect, lazy, Suspense } from 'react';
import { flushSync } from 'react-dom';
import { Header } from './components/layout/Header';
import { TabNav, FormTab, NavigationTarget } from './components/layout/TabNav';
import { SealApprovalForm } from './components/forms/SealApprovalForm';
import { PaymentRequestForm } from './components/forms/PaymentRequestForm';
import type { FormRecordsViewState } from './components/forms/FormRecordsPanel';
import { OpenSavedFormDialog } from './components/forms/OpenSavedFormDialog';
import { AttachmentSection } from './components/forms/AttachmentSection';
import { useFormAttachments } from './services/useFormAttachments';
import { ATTACHMENT_PARTIAL_FAILURE } from './services/formAttachments';
import { PreviewModal } from './components/preview/PreviewModal';
import { SealApprovalView } from './components/preview/SealApprovalView';
import { PaymentRequestView } from './components/preview/PaymentRequestView';
import { buildSplitRequest, getPaymentSplits, validatePaymentSplits } from './services/paymentSplits';
import { createInitialSealApprovalData, SealApprovalData } from './models/sealApproval';
import { createInitialPaymentRequestData, PaymentRequestData } from './models/paymentRequest';
import type { ClaimOutcomeStatus, FormRecord } from './models/backend';
import { storageService } from './services/storage';
import { deserializeSealApproval, deserializePaymentRequest, extractYearFromDate } from './services/formAdapters';
import { getSealApprovalBaseFilename, getPaymentRequestBaseFilename } from './utils/filename';
import { validateTaxId } from './services/companyLookup';
import { parseSafeAmount } from './services/budgetUsage';
import {
  applyClaimOutcomes,
  findDuplicateHistoricalClaims,
  findUnconfirmedClaims,
  findUnconfirmedScopeClaims,
  hasHistoricalClaimScope,
  loadPaymentHistory,
  preparePaymentHistory,
  type UnconfirmedClaim,
} from './services/paymentHistory';
import { ClaimConfirmationDialog } from './components/forms/ClaimConfirmationDialog';
import { rememberOpenedForm } from './services/recentForms';
import { findDuplicateAllocationIndexes, getExtraAllocations, hasMultipleAllocations, type PaymentPrevious } from './services/paymentAllocations';
import { validatePaymentHierarchy, PaymentValidationMode } from './services/paymentValidation';
import { backendStorageService } from './services/backendStorage';
import { BackendApiError } from './services/backendClient';
import { blobToBase64, downloadBlob } from './utils/fileBlob';
import { formatLocalDate, getDatabaseYearOptions } from './utils/date';
import { DEFAULT_FILTER_STATE } from './utils/formRecordsFilter';
import { SaveProgress, type SaveProgressState, type SaveStepState } from './components/layout/SaveProgress';
import {
  AlertCircle,
  Eye,
  Loader2,
  CheckCircle2,
} from 'lucide-react';


interface PendingArchiveInfo {
  formId: string;
  formType: 'seal' | 'payment';
  snapshotJson: string;
  version: number;
}

// 非首屏分頁與檔案產生器改為按需載入，縮小首次載入體積
const FormRecordsPanel = lazy(() => import('./components/forms/FormRecordsPanel').then(m => ({ default: m.FormRecordsPanel })));
const MasterDataPanel = lazy(() => import('./components/master-data/MasterDataPanel').then(m => ({ default: m.MasterDataPanel })));
const BillingCyclesPanel = lazy(() => import('./components/master-data/BillingCyclesPanel').then(m => ({ default: m.BillingCyclesPanel })));

const loadSealExcel = () => import('./generators/excel/sealApprovalExcel');
const loadPaymentExcel = () => import('./generators/excel/paymentRequestExcel');
const loadPdfHelper = () => import('./generators/pdf/pdfHelper');
type SealExcelModule = typeof import('./generators/excel/sealApprovalExcel');
type PaymentExcelModule = typeof import('./generators/excel/paymentRequestExcel');
type PdfHelperModule = typeof import('./generators/pdf/pdfHelper');
const generateSealApprovalExcel = async (...args: Parameters<SealExcelModule['generateSealApprovalExcel']>) =>
  (await loadSealExcel()).generateSealApprovalExcel(...args);
const generatePaymentRequestExcel = async (...args: Parameters<PaymentExcelModule['generatePaymentRequestExcel']>) =>
  (await loadPaymentExcel()).generatePaymentRequestExcel(...args);
const generatePdfFromElement = async (...args: Parameters<PdfHelperModule['generatePdfFromElement']>) =>
  (await loadPdfHelper()).generatePdfFromElement(...args);

/** 瀏覽器閒置時預先載入，讓第一次存檔／切換分頁不需等待下載 */
function preloadDeferredModules() {
  const run = () => {
    void loadSealExcel(); void loadPaymentExcel(); void loadPdfHelper();
    void import('./components/forms/FormRecordsPanel');
    void import('./components/master-data/MasterDataPanel');
    void import('./components/master-data/BillingCyclesPanel');
  };
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (idle) idle(run, { timeout: 4000 }); else window.setTimeout(run, 2000);
}

const PanelFallback: React.FC = () => (
  <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500" role="status">
    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />載入中…
  </div>
);

const taipeiYear = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Taipei' });
const taipeiDate = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Taipei' });
/** 開啟請款單時回頭確認的月數（本月以前） */
const CLAIM_CONFIRM_LOOKBACK_MONTHS = 3;

function shiftMonth(month: string, delta: number): string {
  const [year, value] = month.split('-').map(Number);
  const index = year * 12 + (value - 1) + delta;
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`;
}

interface ClaimReview {
  claims: UnconfirmedClaim[];
  reason: string;
  resolve: (outcomes: Record<string, ClaimOutcomeStatus> | null) => void;
}
const FIRST_HISTORICAL_DATE = '1901-01-01';

const MainApp: React.FC = () => {
  const [activeTab, setActiveTab] = useState<FormTab>('seal');
  const isFormTab = activeTab === 'seal' || activeTab === 'payment';
  const [isHistoricalPayment, setIsHistoricalPayment] = useState(false);
  const historicalPaymentActive = activeTab === 'payment' && isHistoricalPayment;
  const currentYear = Number(taipeiYear.format(new Date()));
  const lastHistoricalDate = `${currentYear - 1}-12-31`;
  const [claimSection, setClaimSection] = useState<'cycle' | 'summary'>('cycle');
  const [masterSection, setMasterSection] = useState<'projects' | 'subprojects' | 'budgets' | 'vendors'>('projects');
  const [sealData, setSealData] = useState<SealApprovalData>(createInitialSealApprovalData);
  const [paymentData, setPaymentData] = useState<PaymentRequestData>(createInitialPaymentRequestData);
  const savedSealData = useRef(sealData);
  const savedPaymentData = useRef(paymentData);
  const [paymentEditorRevision, setPaymentEditorRevision] = useState(0);
  const [historicalLookup, setHistoricalLookup] = useState<{ key: string; forms: FormRecord[] | null }>();
  const historicalLookupRequest = useRef(0);
  const historicalProjectId = historicalPaymentActive && hasHistoricalClaimScope(paymentData) &&
    Boolean(paymentData.applyDate || paymentData.installment?.trim()) ? paymentData.projectId : undefined;
  const historicalLookupKey = historicalProjectId ? `${paymentEditorRevision}:${currentYear}:${historicalProjectId}` : '';
  const currentHistoricalLookup = historicalLookup?.key === historicalLookupKey ? historicalLookup : undefined;
  const historicalCheckStatus = !currentHistoricalLookup ? 'checking' : currentHistoricalLookup.forms ? 'ready' : 'unavailable';
  const historicalMatches = currentHistoricalLookup?.forms ? findDuplicateHistoricalClaims(paymentData, currentHistoricalLookup.forms) : [];
  const historicalSaveBlocked = Boolean(historicalProjectId && (historicalCheckStatus === 'checking' || historicalMatches.length));

  useEffect(() => { preloadDeferredModules(); }, []);

  useEffect(() => {
    if (!historicalProjectId) {
      setHistoricalLookup(undefined);
      return;
    }

    const request = ++historicalLookupRequest.current;
    loadPaymentHistory(currentYear, historicalProjectId).then(forms => {
      if (request === historicalLookupRequest.current) setHistoricalLookup({ key: historicalLookupKey, forms });
    }, () => {
      if (request === historicalLookupRequest.current) setHistoricalLookup({ key: historicalLookupKey, forms: null });
    });
    return () => { historicalLookupRequest.current += 1; };
  }, [currentYear, historicalProjectId, historicalLookupKey]);

  const newFormDialogRef = useRef<HTMLDialogElement>(null);
  const [isOpenSavedForm, setIsOpenSavedForm] = useState(false);
  const [recordsView, setRecordsView] = useState<FormRecordsViewState>(() => ({
    selectedYear: new Date().getFullYear(),
    selectedType: 'all',
    filterState: DEFAULT_FILTER_STATE,
    showAdvancedFilters: false,
  }));
  const [databaseYears, setDatabaseYears] = useState(() => {
    const currentYear = new Date().getFullYear();
    return Array.from({ length: 5 }, (_, index) => currentYear + 1 - index);
  });
  const [yearListRevision, setYearListRevision] = useState(0);
  const needsDatabaseYears = isOpenSavedForm || activeTab === 'records' || (activeTab === 'master' && masterSection === 'budgets');

  useEffect(() => {
    if (!needsDatabaseYears) return;
    let current = true;
    backendStorageService.listDatabaseYears()
      .then(years => {
        if (!current || !Array.isArray(years)) return;
        const availableYears = getDatabaseYearOptions(years);
        if (availableYears.length) setDatabaseYears(availableYears);
      })
      .catch(() => {
        // 保留上一次的年度清單，讓查詢仍可使用。
      });
    return () => { current = false; };
  }, [needsDatabaseYears, yearListRevision]);

  // 表單後端持久化 ID 與 Version 追蹤（若有值表示為更新既有表單，若為 null 表示為建立新表單）
  const [currentSealFormId, setCurrentSealFormId] = useState<string | null>(null);
  const [currentSealVersion, setCurrentSealVersion] = useState<number | null>(null);
  const [currentPaymentFormId, setCurrentPaymentFormId] = useState<string | null>(null);
  const [currentPaymentVersion, setCurrentPaymentVersion] = useState<number | null>(null);
  const [pendingArchive, setPendingArchive] = useState<PendingArchiveInfo | null>(null);
  const attachments = useFormAttachments();
  const [isPaymentOverBudget, setIsPaymentOverBudget] = useState(false);
  const [previousPaymentAmounts, setPreviousPaymentAmounts] = useState<PaymentPrevious>();
  const [installmentManuallyEdited, setInstallmentManuallyEdited] = useState(false);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showSaveValidation, setShowSaveValidation] = useState(false);
  const [saveRequestError, setSaveRequestError] = useState<string | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const closePreview = useCallback(() => setIsPreviewOpen(false), []);
  // 由已存檔請款單產生的單次付款請款單：只供列印與下載，不寫入後端
  const [splitRequest, setSplitRequest] = useState<{ index: number; data: PaymentRequestData; previous: PaymentPrevious } | null>(null);
  const editSplitRequest = (fields: Partial<PaymentRequestData>) =>
    setSplitRequest(current => current && { ...current, data: { ...current.data, ...fields } });
  const [isProcessing, setProcessingState] = useState(false);
  const processingRef = useRef(false);
  const setIsProcessing = (busy: boolean) => {
    // Async callbacks from an earlier render must also respect the form lock.
    processingRef.current = busy;
    setProcessingState(busy);
  };
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  // 存檔流程的步驟進度與各步驟耗時
  const [saveProgress, setSaveProgress] = useState<SaveProgressState | null>(null);
  const stepStartedAt = useRef<Record<string, number>>({});
  const setSaveStep = useCallback((key: string, state: SaveStepState) => {
    const now = performance.now();
    if (state === 'active') stepStartedAt.current[key] = now;
    const started = stepStartedAt.current[key];
    const ms = state !== 'active' && state !== 'pending' && started !== undefined ? now - started : undefined;
    setSaveProgress(current => current && {
      ...current,
      steps: current.steps.map(step => step.key === key ? { ...step, state, ms: ms ?? step.ms } : step),
    });
  }, []);
  useEffect(() => {
    if (saveProgress?.totalMs === undefined) return;
    console.info('[存檔耗時]', Object.fromEntries(saveProgress.steps.map(step =>
      [step.label, step.ms === undefined ? '—' : `${(step.ms / 1000).toFixed(2)}s`])), `共 ${(saveProgress.totalMs / 1000).toFixed(2)}s`);
  }, [saveProgress]);
  const footerRef = useRef<HTMLElement>(null);
  const [footerHeight, setFooterHeight] = useState(96);

  useEffect(() => {
    const footer = footerRef.current;
    if (!footer) return;
    const updateHeight = () => setFooterHeight(footer.offsetHeight);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(footer);
    return () => observer.disconnect();
  }, [isFormTab]);

  useEffect(() => {
    if (isProcessing || !statusMessage) return;
    const timeout = window.setTimeout(() => setStatusMessage(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [isProcessing, statusMessage]);

  const sealPdfRef = useRef<HTMLDivElement>(null);
  const paymentPdfRef = useRef<HTMLDivElement>(null);

  const clearFormErrors = () => {
    setErrors({});
    setSaveRequestError(null);
    setArchiveError(null);
  };

  // 必填欄位驗證
  const validateForm = (mode: PaymentValidationMode = 'read', showSaveError = false): boolean => {
    const newErrors: Record<string, string> = {};

    if (activeTab === 'seal') {
      if (!sealData.company.trim()) newErrors.company = '請選擇或填寫公司名稱';
      if (!sealData.applyDate) newErrors.applyDate = '請選擇申請日期';
      if (!sealData.subject.trim()) newErrors.subject = '請填寫主旨';
      if (sealData.types.length === 0) newErrors.types = '請至少選擇一種申請類型';
    } else if (activeTab === 'payment') {
      if (!paymentData.company.trim()) newErrors.company = '請選擇或填寫公司名稱';
      if (!paymentData.applyDate) newErrors.applyDate = '請選擇申請日期';
      else if (historicalPaymentActive && (paymentData.applyDate < FIRST_HISTORICAL_DATE || paymentData.applyDate > lastHistoricalDate)) {
        newErrors.applyDate = '請填寫本年度以前的原始申請日期';
      }
      if (!paymentData.vendor.trim()) newErrors.vendor = '請填寫受款人／廠商';

      const currentAmt = parseSafeAmount(paymentData.currentAmount);
      if (!paymentData.currentAmount.trim()) {
        newErrors.currentAmount = '請填寫本期請款／驗收／預付額';
      } else if (currentAmt <= 0) {
        newErrors.currentAmount = '請填寫大於 0 之有效請款金額';
      }

      const isBudgeted = paymentData.budgetType !== 'unbudgeted';
      if (mode === 'write' || !(currentPaymentFormId && !paymentData.subProjectId)) {
        Object.assign(newErrors, validatePaymentHierarchy(paymentData, mode, currentPaymentFormId));
      }
      if (isBudgeted) {
        if (!paymentData.budgetItemId) {
          newErrors.budgetItemId = '請選擇預算項目';
        }
        if (isPaymentOverBudget && !hasMultipleAllocations(paymentData)) {
          newErrors.budgetItemId = '本次請款金額超出預算可用額度，無法儲存';
        }
      }

      // 同一張單合併請款的其他分案
      getExtraAllocations(paymentData).forEach((allocation, index) => {
        const key = (field: string) => `extraAllocations.${index}.${field}`;
        if (!allocation.subProjectId) newErrors[key('subProjectId')] = '請選擇分案';
        if (isBudgeted && !allocation.budgetItemId) newErrors[key('budgetItemId')] = '請選擇預算項目';
        if (parseSafeAmount(allocation.currentAmount) <= 0) newErrors[key('currentAmount')] = '請填寫大於 0 之有效請款金額';
      });
      if (findDuplicateAllocationIndexes(paymentData).length > 0) {
        newErrors.extraAllocations = '同一張請款單內有重複的分案' + (isBudgeted ? '與預算項目' : '') + '，請改選或移除。';
      }
      if (isBudgeted && isPaymentOverBudget && hasMultipleAllocations(paymentData)) {
        newErrors.extraAllocations = '有分案的請款金額超出預算可用額度，無法儲存';
      }

      if (paymentData.vendorTaxId && paymentData.vendorTaxId.trim()) {
        const taxId = paymentData.vendorTaxId.trim();
        if (taxId.length !== 8) {
          newErrors.vendorTaxId = '請輸入完整的 8 碼統一編號';
        } else if (!validateTaxId(taxId)) {
          newErrors.vendorTaxId = '統一編號檢核碼不符，請確認號碼';
        }
      }

      // 分次付款的合計與各次欄位；啟用時由各次付款取代單一付款方式
      Object.assign(newErrors, validatePaymentSplits(paymentData));

      // 遠期支票兌現條件驗證
      if (!getPaymentSplits(paymentData).length && paymentData.specialRequirements.postDatedCheck) {
        const sr = paymentData.specialRequirements;
        if (!sr.chequeTimingMode || !['immediate', 'days', 'date'].includes(sr.chequeTimingMode)) {
          newErrors.chequeTerms = '請選擇遠期支票兌現條件（即期／天數／指定兌現日期）';
        } else if (sr.chequeTimingMode === 'days') {
          if (
            sr.chequeDays === undefined ||
            sr.chequeDays === null ||
            isNaN(sr.chequeDays) ||
            sr.chequeDays <= 0 ||
            !Number.isInteger(sr.chequeDays)
          ) {
            newErrors.chequeTerms = '請輸入大於 0 之正整數天數';
          }
        } else if (sr.chequeTimingMode === 'date') {
          if (!sr.postDatedDate || !sr.postDatedDate.trim()) {
            newErrors.chequeTerms = '請選擇指定兌現日期';
          }
        }
      }
    }

    setErrors(newErrors);
    setShowSaveValidation(showSaveError);
    return Object.keys(newErrors).length === 0;
  };

  const changePaymentInstallment = useCallback((installment: string, source: 'manual' | 'automatic') => {
    if (processingRef.current) return;
    if (source === 'manual') {
      setInstallmentManuallyEdited(true);
    } else if (currentPaymentFormId || installmentManuallyEdited) {
      return;
    }
    setPaymentData(data => data.installment === installment ? data : { ...data, installment });
  }, [currentPaymentFormId, installmentManuallyEdited]);

  // 前期請款結果確認對話框（勾選成功 → 再次確認 → 寫入）
  const [claimReview, setClaimReview] = useState<ClaimReview | null>(null);
  // 本次開啟網頁內選擇「稍後再確認」的單，不重複詢問
  const deferredClaimIds = useRef(new Set<string>());
  const askClaimOutcomes = useCallback((claims: UnconfirmedClaim[], reason: string) => {
    const pending = claims.filter(claim => !deferredClaimIds.current.has(claim.formId));
    if (!pending.length) return Promise.resolve(null);
    return new Promise<Record<string, ClaimOutcomeStatus> | null>(resolve => setClaimReview({ claims: pending, reason, resolve }));
  }, []);
  const confirmClaimOutcomes = async (outcomes: Record<string, ClaimOutcomeStatus>) => {
    try {
      await backendStorageService.setFormStatuses({
        items: Object.entries(outcomes).map(([formId, status]) => ({ formId, status })),
      });
    } catch (error) {
      throw new Error(error instanceof BackendApiError ? error.safeMessage : '更新請款結果失敗，請稍後再試。');
    }
    claimReview?.resolve(outcomes);
    setClaimReview(null);
    const rejected = Object.values(outcomes).filter(status => status === 'rejected').length;
    setStatusMessage(`已確認前期請款：成功 ${Object.keys(outcomes).length - rejected} 筆、退回 ${rejected} 筆`);
  };
  const deferClaimOutcomes = () => {
    claimReview?.claims.forEach(claim => deferredClaimIds.current.add(claim.formId));
    claimReview?.resolve(null);
    setClaimReview(null);
  };

  // 次月打開請款單時，確認近幾個月已送出但尚未確認結果的請款（每次開啟網頁一次）
  const monthlyClaimCheckDone = useRef(false);
  useEffect(() => {
    if (activeTab !== 'payment' || isHistoricalPayment || monthlyClaimCheckDone.current) return;
    monthlyClaimCheckDone.current = true;
    const currentMonth = taipeiDate.format(new Date()).slice(0, 7);
    const fromMonth = shiftMonth(currentMonth, -CLAIM_CONFIRM_LOOKBACK_MONTHS);
    backendStorageService.listForms({
      formType: 'payment_request',
      year: Number(currentMonth.slice(0, 4)),
      includePreviousYears: fromMonth.slice(0, 4) !== currentMonth.slice(0, 4),
    }).then(forms => {
      const claims = findUnconfirmedClaims(forms, currentMonth, fromMonth);
      if (claims.length) void askClaimOutcomes(claims, '已進入新的月份，');
    }).catch(() => {
      // 讀取失敗不影響填單；存檔前計算前期累計時仍會再確認同範圍的請款。
      monthlyClaimCheckDone.current = false;
    });
  }, [activeTab, isHistoricalPayment, askClaimOutcomes]);

  const preparePaymentOutput = async () => {
    setStatusMessage('正在讀取前期請款紀錄...');
    const prepared = await preparePaymentHistory(
      paymentData,
      currentPaymentFormId || undefined,
      !currentPaymentFormId && !installmentManuallyEdited,
      async (forms, data) => {
        const claims = findUnconfirmedScopeClaims(data, forms, currentPaymentFormId || undefined);
        if (!claims.length) return forms;
        setStatusMessage('請先確認前期請款結果…');
        const outcomes = await askClaimOutcomes(claims, '計算本期的期次與前期累計前，');
        setStatusMessage('正在讀取前期請款紀錄...');
        return outcomes ? applyClaimOutcomes(forms, outcomes) : forms;
      }
    );
    // PDF 直接讀取目前的 DOM，因此必須先更新期次和金額。
    flushSync(() => {
      setPaymentData(prepared.data);
      setPreviousPaymentAmounts(prepared.previous);
    });
    return prepared;
  };

  // 1. 預覽
  const handlePreview = async () => {
    if (processingRef.current) return;
    if (!validateForm()) return;
    if (activeTab === 'seal') {
      setIsPreviewOpen(true);
      return;
    }

    setIsProcessing(true);
    try {
      await preparePaymentOutput();
      setIsPreviewOpen(true);
    } catch {
      alert('無法讀取前期請款紀錄，請稍後再試。');
    } finally {
      setStatusMessage(null);
      setIsProcessing(false);
    }
  };

  // 分次付款：以已存檔的內容產生單次付款請款單，不受畫面上未存檔的修改影響
  const handleCreateSplitRequest = async (index: number) => {
    if (processingRef.current || !currentPaymentFormId) return;
    const source = savedPaymentData.current;
    if (!getPaymentSplits(source)[index] || Object.keys(validatePaymentSplits(source)).length) {
      alert('這次付款尚未存檔，請先存檔後再產生請款單。');
      return;
    }
    setIsProcessing(true);
    setStatusMessage('正在讀取前期請款紀錄...');
    try {
      const { previous } = await preparePaymentHistory(source, currentPaymentFormId);
      const request = buildSplitRequest(source, index, currentPaymentFormId, previous);
      setSplitRequest({ index, ...request, data: { ...request.data, applyDate: formatLocalDate() } });
    } catch {
      alert('無法讀取前期請款紀錄，請稍後再試。');
    } finally {
      setStatusMessage(null);
      setIsProcessing(false);
    }
  };

  const handleDownloadSplitRequest = async (format: 'xlsx' | 'pdf') => {
    if (processingRef.current || !splitRequest) return;
    const { data, previous, index } = splitRequest;
    const filename = `${getPaymentRequestBaseFilename(data.project, data.vendor, data.applyDate)}_第${index + 1}次付款.${format}`;
    setIsProcessing(true);
    setStatusMessage('正在產生檔案...');
    try {
      const element = document.getElementById('modal-payment-view');
      if (!element) throw new Error('找不到列印渲染容器');
      downloadBlob(format === 'xlsx'
        ? await generatePaymentRequestExcel(data, previous)
        : await generatePdfFromElement(element, filename), filename);
      setStatusMessage('檔案已開始下載！');
    } catch (err: any) {
      alert(`產生檔案失敗：${err.message || err}`);
      setStatusMessage(null);
    } finally {
      setIsProcessing(false);
    }
  };

  // 2. 下載 Excel
  const handleDownloadExcel = async () => {
    if (processingRef.current) return;
    if (!validateForm()) return;
    setIsProcessing(true);
    setStatusMessage('正在產生 Excel 檔案...');

    try {
      if (activeTab === 'seal') {
        const blob = await generateSealApprovalExcel(sealData);
        const baseName = getSealApprovalBaseFilename(sealData.subject, sealData.applyDate, sealData.types);
        downloadBlob(blob, `${baseName}.xlsm`);
      } else if (activeTab === 'payment') {
        const blob = await generatePaymentRequestExcel(paymentData, previousPaymentAmounts);
        const baseName = getPaymentRequestBaseFilename(paymentData.project, paymentData.vendor, paymentData.applyDate);
        downloadBlob(blob, `${baseName}.xlsx`);
      }
      setStatusMessage('Excel 產生完成並已開始下載！');

    } catch (err: any) {
      alert(`產生 Excel 失敗：${err.message || err}`);
      setStatusMessage(null);
    } finally {
      setIsProcessing(false);
    }
  };

  // 3. 下載 PDF
  const handleDownloadPdf = async () => {
    if (processingRef.current) return;
    if (!validateForm()) return;
    setIsProcessing(true);
    setStatusMessage('正在排版並產生 PDF...');

    try {
      if (activeTab === 'seal') {
        const el = document.getElementById('modal-seal-view') || document.getElementById('hidden-seal-view');
        if (!el) throw new Error('找不到列印渲染容器');
        const baseName = getSealApprovalBaseFilename(sealData.subject, sealData.applyDate, sealData.types);
        const blob = await generatePdfFromElement(el, `${baseName}.pdf`);
        downloadBlob(blob, `${baseName}.pdf`);
      } else if (activeTab === 'payment') {
        const el = document.getElementById('modal-payment-view') || document.getElementById('hidden-payment-view');
        if (!el) throw new Error('找不到列印渲染容器');
        const baseName = getPaymentRequestBaseFilename(paymentData.project, paymentData.vendor, paymentData.applyDate);
        const blob = await generatePdfFromElement(el, `${baseName}.pdf`);
        downloadBlob(blob, `${baseName}.pdf`);
      }
      setStatusMessage('PDF 產生完成並已開始下載！');

    } catch (err: any) {
      alert(`產生 PDF 失敗：${err.message || err}`);
      setStatusMessage(null);
    } finally {
      setIsProcessing(false);
    }
  };

  // 4. 下載 Excel + PDF
  const handleDownloadBoth = async () => {
    if (processingRef.current) return;
    if (!validateForm()) return;
    setIsProcessing(true);
    setStatusMessage('正在連續產生 Excel 與 PDF 檔案...');

    try {
      if (activeTab === 'seal') {
        const baseName = getSealApprovalBaseFilename(sealData.subject, sealData.applyDate, sealData.types);
        const excelBlob = await generateSealApprovalExcel(sealData);
        downloadBlob(excelBlob, `${baseName}.xlsm`);

        const el = document.getElementById('modal-seal-view') || document.getElementById('hidden-seal-view');
        if (el) {
          const pdfBlob = await generatePdfFromElement(el, `${baseName}.pdf`);
          downloadBlob(pdfBlob, `${baseName}.pdf`);
        }
      } else if (activeTab === 'payment') {
        const baseName = getPaymentRequestBaseFilename(paymentData.project, paymentData.vendor, paymentData.applyDate);
        const { data, previous } = await preparePaymentOutput();
        const excelBlob = await generatePaymentRequestExcel(data, previous);
        downloadBlob(excelBlob, `${baseName}.xlsx`);

        const el = document.getElementById('modal-payment-view') || document.getElementById('hidden-payment-view');
        if (el) {
          const pdfBlob = await generatePdfFromElement(el, `${baseName}.pdf`);
          downloadBlob(pdfBlob, `${baseName}.pdf`);
        }
      }
      setStatusMessage('Excel 與 PDF 已全部成功下載！');

    } catch (err: any) {
      alert(`連續下載失敗：${err.message || err}`);
      setStatusMessage(null);
    } finally {
      setIsProcessing(false);
    }
  };

  // 官方主要正式動作：完成並產生表單（儲存最新 Form -> 產出雙檔 -> 同時歸檔 Google Drive -> 回寫 IDs -> 本機下載雙檔）
  const handleCompleteAndGenerate = async () => {
    if (processingRef.current) return;
    if ((activeTab === 'seal' || activeTab === 'payment') && attachments.pendingAttachmentRetry[activeTab]) {
      alert('尚有附件上傳失敗，請先重試或移除失敗附件。');
      return;
    }
    setSaveRequestError(null);
    setArchiveError(null);
    if (!validateForm('write', true)) return;
    setIsProcessing(true);

    const currentFormType = activeTab as 'seal' | 'payment';
    // 附件上傳與 Excel/PDF 歸檔互不相依，表單存檔成功後兩者同時進行以縮短等待時間。
    let attachmentTask: Promise<boolean> | null = null;
    const saveStartedAt = performance.now();
    stepStartedAt.current = {};
    setSaveProgress({
      formType: currentFormType,
      steps: [
        ...(currentFormType === 'payment' ? [{ key: 'history', label: '讀取前期請款', state: 'pending' as const }] : []),
        { key: 'save', label: '存檔', state: 'pending' },
        { key: 'excel', label: 'Excel', state: 'pending' },
        { key: 'pdf', label: 'PDF', state: 'pending' },
        { key: 'archive', label: '歸檔', state: 'pending' },
        ...(attachments.pending[currentFormType].length ? [{ key: 'attachments', label: '附件', state: 'pending' as const }] : []),
      ],
    });

    try {
      let outputPaymentData = paymentData;
      let previous: PaymentPrevious | undefined;
      if (currentFormType === 'payment') {
        setSaveStep('history', 'active');
        try {
          const prepared = await preparePaymentOutput();
          outputPaymentData = prepared.data;
          previous = prepared.previous;
          setSaveStep('history', 'done');
        } catch {
          setSaveRequestError('無法讀取前期請款紀錄，請稍後再試。');
          setStatusMessage(null);
          return;
        }
      }

      const currentDataJson = JSON.stringify(currentFormType === 'seal' ? sealData : outputPaymentData);

      // 檢查前次歸檔重試是否仍對應同一份表單資料。
      const retryArchive = pendingArchive &&
        pendingArchive.formType === currentFormType &&
        pendingArchive.snapshotJson === currentDataJson &&
        pendingArchive.formId &&
        typeof pendingArchive.version === 'number' ? pendingArchive : null;
      let targetFormId = retryArchive?.formId || '';
      let targetVersion = retryArchive?.version ?? 1;

      // 1. 若非有效的 pending 重試狀態，先執行表單儲存
      if (retryArchive) {
        setSaveProgress(current => current && { ...current, steps: current.steps.filter(step => step.key !== 'save') });
      } else {
        setSaveStep('save', 'active');
      }
      if (!retryArchive) {
        setStatusMessage('正在儲存最新表單資料...');
        try {
          if (currentFormType === 'seal') {
            const expVer = currentSealFormId && currentSealVersion ? currentSealVersion : undefined;
            const res = await storageService.saveSealApproval(sealData, currentSealFormId || undefined, expVer);
            if (!res.id) throw new Error('儲存用印／簽呈後未取得有效表單編號');
            targetFormId = res.id;
            targetVersion = typeof res.version === 'number' ? res.version : (currentSealVersion || 1) + 1;
            savedSealData.current = sealData;
            setCurrentSealFormId(res.id);
            setCurrentSealVersion(targetVersion);
          } else {
            const expVer = currentPaymentFormId && currentPaymentVersion ? currentPaymentVersion : undefined;
            const res = await storageService.savePaymentRequest(outputPaymentData, currentPaymentFormId || undefined, expVer);
            if (!res.id) throw new Error('儲存請款單後未取得有效表單編號');
            targetFormId = res.id;
            targetVersion = typeof res.version === 'number' ? res.version : (currentPaymentVersion || 1) + 1;
            savedPaymentData.current = outputPaymentData;
            setCurrentPaymentFormId(res.id);
            setCurrentPaymentVersion(targetVersion);
          }
          setSaveStep('save', 'done');
          // 儲存成功，記錄 pendingArchive 狀態（綁定已儲存成功的權威版本）
          setPendingArchive({
            formId: targetFormId,
            formType: currentFormType,
            snapshotJson: currentDataJson,
            version: targetVersion,
          });
        } catch (saveErr) {
          // 初始儲存失敗：絕不宣稱表單已妥善儲存！清除 pending archive！
          setPendingArchive(null);
          const message = saveErr instanceof BackendApiError ? saveErr.safeMessage : '儲存表單時發生錯誤，請稍後再試。';
          setSaveRequestError(message);
          setStatusMessage(null);
          return;
        }
      } else {
        setStatusMessage('偵測到前次已儲存之表單，直接進行產檔與雲端歸檔重試...');
      }

      if (!targetFormId) {
        throw new Error('未取得有效表單編號，無法進行產檔歸檔');
      }

      // Even unexpected attachment errors must not be reported as a formal archive failure.
      if (attachments.pending[currentFormType].length) setSaveStep('attachments', 'active');
      attachmentTask = attachments.upload(currentFormType, targetFormId, targetVersion)
        .catch(() => false)
        .then(ok => {
          if (attachments.pending[currentFormType].length) setSaveStep('attachments', ok ? 'done' : 'failed');
          return ok;
        });

      // 2. 使用現有 generator 產生 Excel/XLSM Blob
      setStatusMessage('正在產生 Excel/XLSM 檔案...');
      setSaveStep('excel', 'active');
      let excelBlob: Blob;
      let excelFileName: string;
      let excelMimeType: string;

      if (currentFormType === 'seal') {
        const baseName = getSealApprovalBaseFilename(sealData.subject, sealData.applyDate, sealData.types);
        excelFileName = `${baseName}.xlsm`;
        excelMimeType = 'application/vnd.ms-excel.sheet.macroEnabled.12';
        excelBlob = await generateSealApprovalExcel(sealData);
      } else {
        const baseName = getPaymentRequestBaseFilename(paymentData.project, paymentData.vendor, paymentData.applyDate);
        excelFileName = `${baseName}.xlsx`;
        excelMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        excelBlob = await generatePaymentRequestExcel(outputPaymentData, previous);
      }

      setSaveStep('excel', 'done');

      // 3. 使用現有 PDF generator 產生 PDF Blob
      setStatusMessage('正在排版並產生 PDF 檔案...');
      setSaveStep('pdf', 'active');
      let pdfBlob: Blob;
      let pdfFileName: string;
      const pdfMimeType = 'application/pdf';

      if (currentFormType === 'seal') {
        const el = document.getElementById('modal-seal-view') || document.getElementById('hidden-seal-view');
        if (!el) throw new Error('找不到用印簽呈列印渲染容器');
        const baseName = getSealApprovalBaseFilename(sealData.subject, sealData.applyDate, sealData.types);
        pdfFileName = `${baseName}.pdf`;
        pdfBlob = await generatePdfFromElement(el, pdfFileName);
      } else {
        const el = document.getElementById('modal-payment-view') || document.getElementById('hidden-payment-view');
        if (!el) throw new Error('找不到請款單列印渲染容器');
        const baseName = getPaymentRequestBaseFilename(paymentData.project, paymentData.vendor, paymentData.applyDate);
        pdfFileName = `${baseName}.pdf`;
        pdfBlob = await generatePdfFromElement(el, pdfFileName);
      }

      setSaveStep('pdf', 'done');

      // 4. 將兩個 Blob 轉為 raw base64
      setStatusMessage('表單已儲存，正在歸檔 Excel 與 PDF…');
      setSaveStep('archive', 'active');
      const [excelBase64, pdfBase64] = await Promise.all([
        blobToBase64(excelBlob),
        blobToBase64(pdfBlob),
      ]);

      // 5. 呼叫後端歸檔 API（單一請求原子操作，帶入 expectedVersion 防護）
      await backendStorageService.archiveFormFiles({
        formId: targetFormId,
        expectedVersion: targetVersion,
        excel: {
          fileName: excelFileName,
          mimeType: excelMimeType,
          base64: excelBase64,
        },
        pdf: {
          fileName: pdfFileName,
          mimeType: pdfMimeType,
          base64: pdfBase64,
        },
      });

      // 6. archive 成功後，清除 pending 狀態
      setPendingArchive(null);
      setSaveStep('archive', 'done');

      // 7. 本機下載 Excel/XLSM 與 PDF（重要：本機下載的 Blob 必須就是剛剛上傳歸檔的同一份 Blob）
      downloadBlob(excelBlob, excelFileName);
      downloadBlob(pdfBlob, pdfFileName);

      // 8. Formal archive/download are complete; attachment retry is independent.
      if (attachments.pending[currentFormType].length) setStatusMessage('Excel 與 PDF 已歸檔，正在上傳附件…');
      const attachmentSuccess = await attachmentTask;
      attachmentTask = null;
      if (!attachmentSuccess) {
        setStatusMessage(ATTACHMENT_PARTIAL_FAILURE);
        return;
      }

      // 9. 正式完成訊息
      setStatusMessage('表單已儲存，Excel 與 PDF 已歸檔並開始下載。');

    } catch (archiveErr: any) {
      if (archiveErr?.code === 'VERSION_CONFLICT' || archiveErr?.message?.includes('其他使用者更新')) {
        setPendingArchive(null);
        alert('此表單已由其他使用者更新，為避免覆蓋最新資料，請重新載入最新版本後再編輯。');
      } else {
        // 歸檔階段非衝突失敗：因 Form Save 已成功，保留 pending 狀態供重試
        const message = archiveErr instanceof BackendApiError ? archiveErr.safeMessage : '產生或上傳檔案時發生錯誤。';
        setArchiveError('表單已儲存，檔案歸檔未完成。' + message + '可再次點「存檔並歸檔」重試。');
      }
      setStatusMessage(null);
      // 歸檔失敗時仍等待附件上傳結束，避免使用者在上傳途中再次編輯或存檔。
      if (attachmentTask && !(await attachmentTask)) setStatusMessage(ATTACHMENT_PARTIAL_FAILURE);
    } finally {
      const totalMs = performance.now() - saveStartedAt;
      // 尚在進行中的步驟代表在此中斷，標示為失敗；未開始的步驟維持灰色
      setSaveProgress(current => {
        if (!current) return current;
        const now = performance.now();
        const steps = current.steps.map(step => step.state === 'active'
          ? { ...step, state: 'failed' as const, ms: now - (stepStartedAt.current[step.key] ?? now) }
          : step);
        return { ...current, steps, totalMs };
      });
      setIsProcessing(false);
    }
  };

  const handleSaveHistoricalPayment = async () => {
    if (processingRef.current || historicalSaveBlocked) return;
    setSaveRequestError(null);
    if (!validateForm('write', true)) return;
    if (!historicalProjectId) return;
    setIsProcessing(true);
    setStatusMessage('正在核對原始日期與期次…');

    try {
      // 送出前再取一次紀錄，涵蓋填寫期間新增的請款。
      historicalLookupRequest.current += 1;
      let forms: FormRecord[];
      try {
        forms = await loadPaymentHistory(currentYear, historicalProjectId);
      } catch {
        setHistoricalLookup({ key: historicalLookupKey, forms: null });
        setSaveRequestError('暫時無法核對請款資料，請再按「儲存補登」重試。');
        setStatusMessage(null);
        return;
      }
      setHistoricalLookup({ key: historicalLookupKey, forms });
      if (findDuplicateHistoricalClaims(paymentData, forms).length > 0) {
        setStatusMessage(null);
        return;
      }
      setStatusMessage('正在補登舊年度請款…');
      const record = await storageService.saveHistoricalPaymentRequest(paymentData);
      const year = extractYearFromDate(paymentData.applyDate);
      setDatabaseYears(years => getDatabaseYearOptions(years, year));
      setYearListRevision(revision => revision + 1);
      setRecordsView({
        selectedYear: year,
        selectedType: 'payment_request',
        filterState: DEFAULT_FILTER_STATE,
        showAdvancedFilters: false,
        highlightedFormId: record.formId,
      });
      resetPaymentEditor(false);
      clearFormErrors();
      setActiveTab('records');
      setStatusMessage(`已補登 ${year} 年度請款（${record.formId}）`);
    } catch (error) {
      setSaveRequestError(error instanceof BackendApiError ? error.safeMessage : '補登失敗，請稍後再試。');
      setStatusMessage(null);
    } finally {
      setIsProcessing(false);
    }
  };

  const resetPaymentEditor = (historical: boolean) => {
    const initialData = createInitialPaymentRequestData();
    if (historical) {
      initialData.applyDate = '';
      initialData.installment = '';
    }
    savedPaymentData.current = initialData;
    setPaymentData(initialData);
    setIsHistoricalPayment(historical);
    setCurrentPaymentFormId(null);
    setCurrentPaymentVersion(null);
    setInstallmentManuallyEdited(historical);
    setPreviousPaymentAmounts(undefined);
    setIsPaymentOverBudget(false);
    setPaymentEditorRevision(revision => revision + 1);
  };

  // 開新表單 / 清空重填
  const handleResetForm = (kind: 'seal' | 'payment', historical = false) => {
    if (processingRef.current) return;
    if (attachments.pendingAttachmentRetry[kind]) {
      alert('尚有失敗附件，請先重試或移除後再繼續。');
      return;
    }
    const label = kind === 'seal' ? '用印／簽呈表單' : historical ? '補登請款單' : '請款單';
    const data = kind === 'seal' ? sealData : paymentData;
    const savedData = kind === 'seal' ? savedSealData.current : savedPaymentData.current;
    const hasUnsavedChanges = JSON.stringify(data) !== JSON.stringify(savedData) || attachments.pending[kind].length > 0;
    const resettingSameForm = activeTab === kind && (kind === 'seal' || isHistoricalPayment === historical);
    if ((resettingSameForm || hasUnsavedChanges) && !confirm(`確定要建立全新${label}嗎？未儲存的變更將會遺失。`)) {
      return;
    }

    attachments.clear(kind);
    if (kind === 'seal') {
      savedSealData.current = createInitialSealApprovalData();
      setSealData(savedSealData.current);
      setCurrentSealFormId(null);
      setCurrentSealVersion(null);
    } else {
      resetPaymentEditor(historical);
    }
    setPendingArchive(current => current?.formType === kind ? null : current);
    clearFormErrors();
    setSaveProgress(null);
    setActiveTab(kind);
    setStatusMessage(historical ? null : `已切換為全新${label}`);
    newFormDialogRef.current?.close();
  };

  const handleOpenForm = (record: FormRecord, year: number): boolean => {
    if (processingRef.current) return false;
    const kind = record.formType === 'seal_approval' ? 'seal' : 'payment';
    const label = kind === 'seal' ? '用印／簽呈' : '請款單';
    if (attachments.pendingAttachmentRetry[kind]) {
      alert('尚有失敗附件，請先重試或移除後再繼續。');
      return false;
    }

    const currentData = kind === 'seal' ? sealData : paymentData;
    const savedData = kind === 'seal' ? savedSealData.current : savedPaymentData.current;
    const pendingChanges = [];
    if (JSON.stringify(currentData) !== JSON.stringify(savedData)) pendingChanges.push('未儲存的表單內容');
    if (attachments.pending[kind].length) pendingChanges.push('尚未歸檔的附件');
    if (pendingChanges.length && !confirm(`目前的${label}有${pendingChanges.join('及')}。開啟舊表單會捨棄這些變更，確定繼續？`)) {
      return false;
    }

    try {
      const version = typeof record.version === 'number' ? record.version : Number(record.version) || 1;
      if (kind === 'seal') {
        const hydrated = deserializeSealApproval(record);
        savedSealData.current = hydrated;
        setSealData(hydrated);
        setCurrentSealFormId(record.formId);
        setCurrentSealVersion(version);
      } else {
        const hydrated = deserializePaymentRequest(record);
        savedPaymentData.current = hydrated;
        setPaymentData(hydrated);
        setIsHistoricalPayment(false);
        setCurrentPaymentFormId(record.formId);
        setCurrentPaymentVersion(version);
        setInstallmentManuallyEdited(false);
        setPreviousPaymentAmounts(undefined);
        setIsPaymentOverBudget(false);
        setPaymentEditorRevision(revision => revision + 1);
      }
    } catch (error) {
      alert(`還原${label}表單失敗：${error instanceof Error ? error.message : String(error)}`);
      return false;
    }

    attachments.clear(kind);
    setPendingArchive(current => current?.formType === kind ? null : current);
    clearFormErrors();
    setSaveProgress(null);
    setActiveTab(kind);
    setStatusMessage(`已載入${label}表單：${record.formId}`);
    rememberOpenedForm(record, year);
    return true;
  };

  // 保留底層函數供其他流程使用，避免 TS6133 警告
  void handleDownloadBoth;

  const duplicateSaveError = historicalMatches.length > 0 ? '原始日期或期次已有請款紀錄，請核對欄位旁的表單編號。' : undefined;
  const saveErrorMessage = duplicateSaveError || saveRequestError || (showSaveValidation ? Object.values(errors)[0] : undefined);
  const canRetryAttachments = isFormTab && !historicalPaymentActive && Boolean(attachments.pendingAttachmentRetry[activeTab]?.attachments.length);
  const canRetryArchive = !isProcessing && !archiveError && pendingArchive?.formType === activeTab;
  const retryStatus = canRetryAttachments ? ATTACHMENT_PARTIAL_FAILURE : canRetryArchive ? '表單已儲存，檔案待歸檔。' : null;
  const currentStatus = !isPreviewOpen && !splitRequest && (statusMessage || retryStatus);
  const attachmentStatus = currentStatus === ATTACHMENT_PARTIAL_FAILURE;
  const statusContent = currentStatus && (
    <>
      {isProcessing ? <Loader2 aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin text-blue-600" /> : attachmentStatus ? (
        <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-amber-600" />
      ) : <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-emerald-600" />}
      <span>{currentStatus}</span>
    </>
  );

  const handleRetryAttachments = async (kind: 'seal' | 'payment') => {
    if (!attachments.pendingAttachmentRetry[kind] || processingRef.current) return;
    setIsProcessing(true);
    setStatusMessage('正在重試附件歸檔…');
    try {
      const success = await attachments.retryFailed(kind);
      setStatusMessage(success ? '附件已成功歸檔。' : ATTACHMENT_PARTIAL_FAILURE);
    } catch {
      setStatusMessage(ATTACHMENT_PARTIAL_FAILURE);
    } finally { setIsProcessing(false); }
  };

  return (
    <div className="min-h-screen flex flex-col bg-gradient-to-b from-slate-50 to-slate-100">
      <Header
        onOpenSavedForm={() => setIsOpenSavedForm(true)}
        onOpenNewForm={() => {
          if (processingRef.current) return;
          if (isFormTab) handleResetForm(activeTab, historicalPaymentActive);
          else newFormDialogRef.current?.showModal();
        }}
        newFormOpensDialog={!isFormTab}
        disabled={isProcessing}
      />
      <dialog
        ref={newFormDialogRef}
        aria-labelledby="new-form-title"
        className="no-print m-auto w-[calc(100%-1.5rem)] max-w-sm rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
      >
        <h2 id="new-form-title" className="text-lg font-bold">開新表單</h2>
        <p className="mt-1 text-sm text-slate-600">選擇表單類型</p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <button type="button" className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-3 text-sm font-semibold text-blue-800 hover:bg-blue-100" onClick={() => handleResetForm('seal')}>
            用印／簽呈
          </button>
          <button type="button" className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-3 text-sm font-semibold text-blue-800 hover:bg-blue-100" onClick={() => handleResetForm('payment')}>
            請款單
          </button>
        </div>
        <form method="dialog" className="mt-3 text-right">
          <button type="submit" className="min-h-10 rounded-lg px-3 text-sm text-slate-600 hover:bg-slate-100">取消</button>
        </form>
      </dialog>
      {isOpenSavedForm && (
        <OpenSavedFormDialog
          initialType={activeTab === 'seal' ? 'seal_approval' : activeTab === 'payment' ? 'payment_request' : 'all'}
          databaseYears={databaseYears}
          onOpenForm={handleOpenForm}
          onDismiss={() => setIsOpenSavedForm(false)}
        />
      )}

      {claimReview && (
        <ClaimConfirmationDialog
          key={claimReview.claims.map(claim => claim.formId).join()}
          claims={claimReview.claims}
          reason={claimReview.reason}
          onConfirm={confirmClaimOutcomes}
          onLater={deferClaimOutcomes}
        />
      )}

      <main className="flex-1 max-w-5xl w-full mx-auto p-3 sm:p-6" style={{ marginBottom: isFormTab ? footerHeight + 16 : 32 }}>
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200">
          {/* 表單／主檔頁籤切換 */}
          <TabNav activeTab={activeTab} claimSection={claimSection} historicalPayment={historicalPaymentActive} masterSection={masterSection} onChange={(target: NavigationTarget) => {
            if (processingRef.current) return;
            if (target.tab === 'claims') {
              if (target.section === 'historical') {
                if (isHistoricalPayment) setActiveTab('payment');
                else handleResetForm('payment', true);
                return;
              }
              setClaimSection(target.section);
            }
            if (target.tab === 'payment' && isHistoricalPayment) {
              handleResetForm('payment');
              return;
            }
            setStatusMessage(null);
            if (target.tab !== activeTab) {
              window.scrollTo({ top: 0, behavior: 'smooth' });
              setSaveProgress(null);
            }
            setActiveTab(target.tab);
            if (target.tab === 'master') setMasterSection(target.section);
            clearFormErrors();
          }} />

          {/* 表單填寫區 或 紀錄區 或 主檔管理區 */}
          <div className="p-4 sm:p-6 lg:p-8">
            <fieldset key={activeTab} disabled={isProcessing} className="min-w-0 animate-fade-in">
            {activeTab === 'seal' && (
              <SealApprovalForm
                data={sealData}
                onChange={(next) => {
                  if (!processingRef.current) setSealData(next);
                }}
                errors={errors}
              />
            )}
            {activeTab === 'payment' && (
              <>
                {historicalPaymentActive && (
                  <div className="mb-5 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3">
                    <h2 className="text-base font-bold text-slate-900">補登舊年度請款</h2>
                    <p className="mt-1 text-sm text-slate-700">系統會依原始申請日期將紀錄存入對應年度。</p>
                  </div>
                )}
                <PaymentRequestForm
                  key={paymentEditorRevision}
                  data={paymentData}
                  onChange={(next) => {
                    if (!processingRef.current) setPaymentData(next);
                  }}
                  errors={errors}
                  currentFormId={currentPaymentFormId || undefined}
                  historicalDateRange={historicalPaymentActive ? { min: FIRST_HISTORICAL_DATE, max: lastHistoricalDate } : undefined}
                  historicalClaimCheck={historicalProjectId ? { status: historicalCheckStatus, matches: historicalMatches } : undefined}
                  installmentManuallyEdited={installmentManuallyEdited}
                  onInstallmentChange={changePaymentInstallment}
                  onOverBudgetChange={setIsPaymentOverBudget}
                  onCreateSplitRequest={handleCreateSplitRequest}
                />
              </>
            )}
            <Suspense fallback={<PanelFallback />}>
            {activeTab === 'records' && (
              <FormRecordsPanel
                onOpenForm={handleOpenForm}
                databaseYears={databaseYears}
                viewState={recordsView}
                setViewState={setRecordsView}
              />
            )}
            {activeTab === 'claims' && <BillingCyclesPanel focusSection={claimSection} />}
            {activeTab === 'master' && (
              <MasterDataPanel
                activeTab={masterSection}
                databaseYears={databaseYears}
                onRefreshDatabaseYears={() => setYearListRevision(revision => revision + 1)}
              />
            )}
            </Suspense>
            </fieldset>
            {isFormTab && !historicalPaymentActive && <AttachmentSection
              key={`${activeTab}-${activeTab === 'seal' ? currentSealFormId : currentPaymentFormId}`}
              formId={activeTab === 'seal' ? currentSealFormId : currentPaymentFormId}
              version={activeTab === 'seal' ? currentSealVersion : currentPaymentVersion}
              projectName={activeTab === 'payment' ? paymentData.project : ''}
              date={activeTab === 'payment' ? paymentData.applyDate : sealData.applyDate}
              pending={attachments.pending[activeTab]} onChange={items => attachments.change(activeTab, items)}
              onDiscardFailed={async id => {
                if (processingRef.current) return;
                setIsProcessing(true);
                try {
                  await attachments.discardFailedAttachment(activeTab, id);
                  setStatusMessage(message => message === ATTACHMENT_PARTIAL_FAILURE ? null : message);
                }
                finally { setIsProcessing(false); }
              }}
              retry={attachments.pendingAttachmentRetry[activeTab]} busy={isProcessing} refresh={attachments.refresh}
            />}
          </div>
        </div>
      </main>

      {!isFormTab && statusContent && (
        <div role="status" className="no-print fixed inset-x-3 bottom-4 z-40 mx-auto flex w-fit max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-800 shadow-lg">
          {statusContent}
        </div>
      )}

      {/* 底部固定操作欄 (ActionBar：僅在表單填寫分頁顯示) */}
      {isFormTab && (
        <footer ref={footerRef} className="fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 py-2.5 sm:py-3 px-3 sm:px-6 shadow-lg">
          {saveProgress && saveProgress.formType === activeTab && <SaveProgress progress={saveProgress} />}
          {(statusContent || canRetryAttachments) && (
            <div className={`mx-auto mb-2 flex max-w-5xl flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-sm ${attachmentStatus ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-slate-700'}`}>
              <div role="status" className="flex items-center gap-2">{statusContent}</div>
              {canRetryAttachments && (
                <button type="button" disabled={isProcessing} onClick={() => void handleRetryAttachments(activeTab)}
                  className="min-h-8 rounded-md px-2 font-semibold text-blue-800 underline disabled:opacity-50">重試附件</button>
              )}
            </div>
          )}
          {archiveError && <p role="alert" className="mx-auto mb-2 max-w-5xl rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">{archiveError}</p>}
          {saveErrorMessage && (
            <p role="alert" className="max-w-5xl mx-auto mb-2 px-3 py-2 rounded-lg bg-red-50 text-red-800 text-sm">
              <strong className="mr-2">無法存檔</strong>{saveErrorMessage}
            </p>
          )}
          <div className="max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-3">
            {/* 表單狀態 */}
            <div className="w-full sm:w-auto flex items-center justify-between sm:justify-start gap-2 text-xs text-slate-600">
              <div className="truncate">
                {activeTab === 'seal' ? (
                  currentSealFormId ? (
                    <span className="inline-flex items-center gap-1 bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-md font-mono text-xs">
                      編輯：{currentSealFormId}
                    </span>
                  ) : (
                    <span className="text-slate-500 font-medium">全新用印／簽呈表單</span>
                  )
                ) : historicalPaymentActive ? (
                  <span className="font-medium text-slate-700">舊年度請款</span>
                ) : (
                  currentPaymentFormId ? (
                    <span className="inline-flex items-center gap-1 bg-amber-50 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-md font-mono text-xs">
                      編輯：{currentPaymentFormId}
                    </span>
                  ) : (
                    <span className="text-slate-500 font-medium">全新請款單</span>
                  )
                )}
              </div>
            </div>

            {/* 操作按鈕群：Desktop 單列，Mobile 並排兩顆按鈕 */}
            <div className={`w-full sm:w-auto grid ${historicalPaymentActive ? 'grid-cols-1' : 'grid-cols-2'} sm:flex sm:items-center gap-2 sm:gap-3`}>
              {/* 主要操作：存檔（完整執行 handleCompleteAndGenerate 流程） */}
              <button
                type="button"
                onClick={historicalPaymentActive ? handleSaveHistoricalPayment : handleCompleteAndGenerate}
                disabled={isProcessing || historicalSaveBlocked}
                className="flex items-center justify-center gap-1.5 px-5 py-2.5 sm:py-2 bg-gradient-to-r from-blue-700 to-indigo-700 hover:from-blue-800 hover:to-indigo-800 text-white rounded-xl text-sm font-bold transition shadow-md active:scale-95 disabled:opacity-50 min-h-[42px]"
                title={historicalPaymentActive ? undefined : '儲存最新表單、產生 Excel/XLSM 及 PDF、同步歸檔至 Google Drive 並於本機下載'}
              >
                <CheckCircle2 className="w-4 h-4 text-emerald-300" />
                <span>{historicalPaymentActive ? '儲存補登' : '存檔並歸檔'}</span>
              </button>

              {/* 次要操作：預覽 */}
              {!historicalPaymentActive && <button
                type="button"
                onClick={handlePreview}
                disabled={isProcessing}
                className="flex items-center justify-center gap-1.5 px-4 py-2.5 sm:py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-xl text-sm font-medium transition active:scale-95 disabled:opacity-50 min-h-[42px]"
              >
                <Eye className="w-4 h-4 text-slate-600" />
                <span>預覽</span>
              </button>}
            </div>
          </div>
        </footer>
      )}

      {/* 彈窗預覽 */}
      <PreviewModal
        isOpen={isPreviewOpen}
        onClose={closePreview}
        busy={isProcessing}
        message={statusMessage}
        type={activeTab === 'payment' ? 'payment' : 'seal'}
        sealData={sealData}
        paymentData={paymentData}
        previousPaymentAmounts={previousPaymentAmounts}
        onDownloadExcel={handleDownloadExcel}
        onDownloadPdf={handleDownloadPdf}
      />

      {splitRequest && (
        <PreviewModal
          isOpen
          onClose={() => setSplitRequest(null)}
          busy={isProcessing}
          message={statusMessage}
          type="payment"
          title={`第 ${splitRequest.index + 1} 次付款請款單`}
          sealData={sealData}
          paymentData={splitRequest.data}
          previousPaymentAmounts={splitRequest.previous}
          onDownloadExcel={() => handleDownloadSplitRequest('xlsx')}
          onDownloadPdf={() => handleDownloadSplitRequest('pdf')}
        >
          {/* 避免輸入法按 Esc 時關閉視窗並遺失說明 */}
          <div className="grid gap-2 sm:grid-cols-[10rem_1fr]" onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}>
            <label className="text-xs font-semibold text-slate-700">
              申請日期
              <input
                type="date"
                value={splitRequest.data.applyDate}
                onChange={event => editSplitRequest({ applyDate: event.target.value })}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm font-normal"
              />
            </label>
            <label className="text-xs font-semibold text-slate-700">
              請款說明
              <textarea
                rows={3}
                value={splitRequest.data.description}
                onChange={event => editSplitRequest({ description: event.target.value })}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm font-normal"
              />
            </label>
          </div>
          <p className="text-xs font-semibold text-amber-800">
            此單依 {currentPaymentFormId} 產生，只供列印送簽，系統不會保存。關閉前請先下載。
          </p>
        </PreviewModal>
      )}

      {/* 背景隱藏列印容器（用於產生高品質 PDF，不干擾畫面） */}
      <div className="no-print pointer-events-none fixed left-0 top-0 -z-50 w-[820px] bg-white opacity-0">
        <div ref={sealPdfRef}>
          <SealApprovalView data={sealData} id="hidden-seal-view" />
        </div>
        <div ref={paymentPdfRef}>
          <PaymentRequestView data={paymentData} previousAmounts={previousPaymentAmounts} id="hidden-payment-view" />
        </div>
      </div>
    </div>
  );
};

export const App: React.FC = () => {
  return <MainApp />;
};

export default App;
