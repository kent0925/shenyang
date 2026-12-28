/**
 * src/services/formAdapters.ts - 表單資料與後端 FormRecord 之適配轉換器
 *
 * 核心責任：
 * 1. SealApprovalData <-> SaveFormPayload / FormRecord 雙向適配轉換。
 * 2. PaymentRequestData <-> SaveFormPayload / FormRecord 雙向適配轉換。
 * 3. 嚴格確保 formType 完整性（不得跨類型還原）。
 * 4. 安全序列化與反序列化，防範損毀之 JSON 導致應用程式崩潰。
 * 5. 絕不在日誌中輸出任何敏感表單或金流內容。
 */

import { SealApprovalData, INITIAL_SEAL_APPROVAL_DATA } from '../models/sealApproval';
import { PaymentRequestData, INITIAL_PAYMENT_REQUEST_DATA, createEmptyPaymentAllocation } from '../models/paymentRequest';
import { getExtraAllocations, totalCurrentAmount } from './paymentAllocations';
import { getPaymentSplits } from './paymentSplits';
import type { SaveFormPayload, FormRecord } from '../models/backend';
import { restoreStoredTaxId } from './companyLookup';
import { normalizeBankFields } from '../utils/bankFields';
import { parsePaymentAmount } from '../utils/format';

/**
 * 由 YYYY-MM-DD 或 ISO 日期字串提取西元年份
 */
export function extractYearFromDate(dateStr?: string): number {
  if (!dateStr) return new Date().getFullYear();
  const match = dateStr.match(/^(\d{4})/);
  if (match && match[1]) {
    const y = parseInt(match[1], 10);
    if (Number.isInteger(y) && y > 1900 && y < 2100) return y;
  }
  return new Date().getFullYear();
}

/** Existing IDs keep their original database, even if the application date changes. */
export function getFormStorageYear(dateStr?: string, formId?: string): number {
  const match = formId?.trim().match(/^FRM-(\d{4})-/);
  return match ? Number(match[1]) : extractYearFromDate(dateStr);
}

export function getFormRecordTitle(record: FormRecord): string {
  if (record.formType === 'payment_request') return record.vendorName || '請款單';
  try {
    const { subject } = deserializeSealApproval(record);
    return typeof subject === 'string' && subject.trim() ? subject.trim() : '用印／簽呈';
  } catch {
    return '用印／簽呈';
  }
}

/**
 * 安全解析數值金額（嚴禁使用 parseInt 截斷金額）
 */
export function parseSafeAmount(val?: string | number): number {
  return parsePaymentAmount(val) ?? 0;
}

// ==========================================
// 1. 用印／簽呈表單 (Seal Approval)
// ==========================================

/**
 * 將 SealApprovalData 轉換為後端 SaveFormPayload
 *
 * Metadata 對應原則：
 * - company: sealData.company (必填)
 * - year: 新表單取申請年度，既有表單沿用編號所屬年度
 * - formType: 'seal_approval'
 * - formId: 若為已載入既有表單則帶入，若為新建則為 undefined（由後端產生）
 * - payloadJson: JSON.stringify(sealData)
 * - 其餘未包含之欄位（如 vendor, amount 等）保持 undefined，絕不憑空捏造
 */
export function serializeSealApproval(data: SealApprovalData, formId?: string, expectedVersion?: number): SaveFormPayload {
  const year = getFormStorageYear(data.applyDate, formId);

  const payload: SaveFormPayload = {
    formType: 'seal_approval',
    company: data.company.trim(),
    year,
    status: 'submitted',
    payloadJson: JSON.stringify(data),
  };

  if (formId && formId.trim() !== '') {
    payload.formId = formId.trim();
    if (typeof expectedVersion === 'number' && Number.isInteger(expectedVersion) && expectedVersion > 0) {
      payload.expectedVersion = expectedVersion;
    }
  }

  return payload;
}

/**
 * 將後端 FormRecord 安全還原為 SealApprovalData
 */
export function deserializeSealApproval(record: FormRecord): SealApprovalData {
  if (record.formType !== 'seal_approval') {
    throw new Error(`表單類型不符：預期為 seal_approval，但收到了 ${record.formType}`);
  }

  if (!record.payloadJson) {
    throw new Error('表單資料為空 (缺少 payloadJson)');
  }

  try {
    const raw = typeof record.payloadJson === 'string'
      ? JSON.parse(record.payloadJson)
      : record.payloadJson;

    if (!raw || typeof raw !== 'object') {
      throw new Error('表單資料格式無效');
    }

    // 與 INITIAL_SEAL_APPROVAL_DATA 進行合併，確保新舊版本欄位齊全
    return {
      ...INITIAL_SEAL_APPROVAL_DATA,
      ...raw,
      company: raw.company || record.company || INITIAL_SEAL_APPROVAL_DATA.company,
      types: Array.isArray(raw.types) ? raw.types : INITIAL_SEAL_APPROVAL_DATA.types,
      subject: raw.subject || '',
      description: raw.description || '',
    };
  } catch (err: any) {
    throw new Error(`此表單資料格式無法讀取：${err.message || 'JSON 解析失敗'}`);
  }
}

// ==========================================
// 2. 請款單 (Payment Request)
// ==========================================

/**
 * 將 PaymentRequestData 轉換為後端 SaveFormPayload
 *
 * Metadata 對應原則：
 * - company: paymentData.company (必填)
 * - year: 新表單取申請年度，既有表單沿用編號所屬年度
 * - formType: 'payment_request'
 * - formId: 若為已載入既有表單則帶入，新建則為 undefined
 * - projectId: paymentData.projectId (若有)
 * - projectName: paymentData.project
 * - vendorId: paymentData.vendorId (若有)
 * - vendorName: paymentData.vendor
 * - vendorTaxId: paymentData.vendorTaxId
 * - amount: parseSafeAmount(paymentData.currentAmount)
 * - budgetType: paymentData.budgetType || 'budgeted'
 * - budgetItemId: paymentData.budgetItemId (若有)
 * - payloadJson: JSON.stringify(paymentData)
 */
export function serializePaymentRequest(data: PaymentRequestData, formId?: string, expectedVersion?: number): SaveFormPayload {
  const year = getFormStorageYear(data.applyDate, formId);
  // 合併多分案時，amount 為所有分案 (1) 請款額合計；各分案明細保存在 payloadJson.extraAllocations。
  const amount = parseSafeAmount(totalCurrentAmount(data));

  const payload: SaveFormPayload = {
    formType: 'payment_request',
    company: data.company.trim(),
    year,
    projectId: data.projectId ? data.projectId.trim() : undefined,
    projectName: data.project ? data.project.trim() : undefined,
    subProjectId: data.subProjectId ? data.subProjectId.trim() : undefined,
    subProjectName: data.subProjectName ? data.subProjectName.trim() : undefined,
    vendorId: data.vendorId ? data.vendorId.trim() : undefined,
    vendorName: data.vendor ? data.vendor.trim() : undefined,
    vendorTaxId: data.vendorTaxId?.trim(),
    amount,
    budgetType: data.budgetType || 'budgeted',
    budgetItemId: data.budgetItemId ? data.budgetItemId.trim() : undefined,
    status: 'submitted',
    payloadJson: JSON.stringify(data),
  };

  if (formId && formId.trim() !== '') {
    payload.formId = formId.trim();
    if (typeof expectedVersion === 'number' && Number.isInteger(expectedVersion) && expectedVersion > 0) {
      payload.expectedVersion = expectedVersion;
    }
  }

  return payload;
}

/**
 * 將後端 FormRecord 安全還原為 PaymentRequestData
 *
 * 向後相容規則：
 * 1. 新資料：完整還原 projectId, vendorId, budgetType, budgetItemId, budgetItemName。
 * 2. 舊資料：若無 budgetItemId，自動視為 unbudgeted，避免歷史表單因缺少 budgetItemId 無法開啟。
 */
export function deserializePaymentRequest(record: FormRecord): PaymentRequestData {
  if (record.formType !== 'payment_request') {
    throw new Error(`表單類型不符：預期為 payment_request，但收到了 ${record.formType}`);
  }

  if (!record.payloadJson) {
    throw new Error('表單資料為空 (缺少 payloadJson)');
  }

  try {
    const parsed = typeof record.payloadJson === 'string'
      ? JSON.parse(record.payloadJson)
      : record.payloadJson;

    if (!parsed || typeof parsed !== 'object') {
      throw new Error('表單資料格式無效');
    }

    // 舊單可能帶入試算表的數字型別銀行欄位
    const raw = normalizeBankFields(parsed);
    if (raw.bankAccount) raw.bankAccount = normalizeBankFields(raw.bankAccount);

    const resolvedBudgetItemId = raw.budgetItemId || record.budgetItemId || '';
    // 若無 budgetItemId 且未明確指定，向後相容設為 unbudgeted
    const resolvedBudgetType: 'budgeted' | 'unbudgeted' =
      raw.budgetType === 'unbudgeted'
        ? 'unbudgeted'
        : resolvedBudgetItemId
        ? 'budgeted'
        : 'unbudgeted';

    const resolvedVendor = raw.vendor || record.vendorName || '';
    const rawAccountName = raw.accountName || raw.bankAccount?.accountName || '';

    // 戶名與受款人／廠商連動判定（含歷史表單相容還原）
    let resolvedAccountNameSameAsVendor: boolean;
    if (typeof raw.accountNameSameAsVendor === 'boolean') {
      resolvedAccountNameSameAsVendor = raw.accountNameSameAsVendor;
    } else {
      // 舊資料沒有 accountNameSameAsVendor 時之相容判斷
      if (rawAccountName && rawAccountName.trim() !== '' && rawAccountName.trim() !== resolvedVendor.trim()) {
        resolvedAccountNameSameAsVendor = false;
      } else {
        resolvedAccountNameSameAsVendor = true;
      }
    }

    // 絕對完整保留原始戶名，絕不可擅自覆蓋或縮減已登記之完整戶名（例如：東勛工程行陳品嘉）
    const resolvedAccountName = rawAccountName && rawAccountName.trim() !== '' ? rawAccountName.trim() : resolvedVendor;

    // 與 INITIAL_PAYMENT_REQUEST_DATA 進行深層合併保護
    return {
      ...INITIAL_PAYMENT_REQUEST_DATA,
      ...raw,
      company: raw.company || record.company || INITIAL_PAYMENT_REQUEST_DATA.company,
      projectId: raw.projectId || record.projectId || '',
      project: raw.project || record.projectName || '',
      subProjectId: raw.subProjectId || record.subProjectId || '',
      subProjectName: raw.subProjectName || record.subProjectName || '',
      vendorId: raw.vendorId || record.vendorId || '',
      vendor: resolvedVendor,
      vendorTaxId: restoreStoredTaxId(raw.vendorTaxId) || restoreStoredTaxId(record.vendorTaxId),
      accountName: resolvedAccountName,
      accountNameSameAsVendor: resolvedAccountNameSameAsVendor,
      budgetType: resolvedBudgetType,
      budgetItemId: resolvedBudgetItemId,
      budgetItemName: raw.budgetItemName || '',
      extraAllocations: getExtraAllocations(raw).map((item) => ({ ...createEmptyPaymentAllocation(), ...item })),
      paymentSplits: raw.paymentSplits ? getPaymentSplits(raw) : undefined,
      bankAccount: {
        ...INITIAL_PAYMENT_REQUEST_DATA.bankAccount,
        ...(raw.bankAccount || {}),
        accountName: resolvedAccountName,
      },
      specialRequirements: (() => {
        const mergedSr = {
          ...INITIAL_PAYMENT_REQUEST_DATA.specialRequirements,
          ...(raw.specialRequirements || {}),
        };

        // 舊「其他付款方式」多選資料相容正規化：若兩者皆為 true，依一致原則保留 offsetBorrowing
        if (mergedSr.wireTransfer && mergedSr.offsetBorrowing) {
          mergedSr.offsetBorrowing = true;
          mergedSr.wireTransfer = false;
        }

        // 遠期支票兌現條件之舊資料平滑相容還原
        if (mergedSr.postDatedCheck) {
          if (!mergedSr.chequeTimingMode) {
            // 檢查是否有舊有 15 天 / 30 天字樣或屬性
            const legacyDays = (raw as any).postDatedTerm || (raw as any).postDatedDays || (raw.specialRequirements as any)?.postDatedDays || (raw.specialRequirements as any)?.postDatedTerm;
            if (legacyDays === 15 || legacyDays === '15' || legacyDays === '15天' || legacyDays === '15 天') {
              mergedSr.chequeTimingMode = 'days';
              mergedSr.chequeDays = 15;
            } else if (legacyDays === 30 || legacyDays === '30' || legacyDays === '30天' || legacyDays === '30 天') {
              mergedSr.chequeTimingMode = 'days';
              mergedSr.chequeDays = 30;
            } else if (mergedSr.chequeDays && mergedSr.chequeDays > 0) {
              mergedSr.chequeTimingMode = 'days';
            } else if (mergedSr.postDatedDate && mergedSr.postDatedDate.trim() !== '') {
              mergedSr.chequeTimingMode = 'date';
            }
          }
        }

        return mergedSr;
      })(),
    };
  } catch (err: any) {
    throw new Error(`此表單資料格式無法讀取：${err.message || 'JSON 解析失敗'}`);
  }
}
