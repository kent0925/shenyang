import { SealApprovalData } from '../models/sealApproval';
import { PaymentRequestData } from '../models/paymentRequest';
import type { FormRecord } from '../models/backend';
import { backendStorageService } from './backendStorage';
import { serializeSealApproval, serializePaymentRequest } from './formAdapters';
import { syncVendorMasterAfterPaymentSave } from './vendorSync';

export interface StorageService {
  saveSealApproval(data: SealApprovalData, formId?: string, expectedVersion?: number): Promise<{ success: boolean; id?: string; version?: number }>;
  savePaymentRequest(data: PaymentRequestData, formId?: string, expectedVersion?: number): Promise<{ success: boolean; id?: string; version?: number }>;
  saveHistoricalPaymentRequest(data: PaymentRequestData): Promise<FormRecord>;
}

/**
 * 正式後端儲存適配服務：
 * 將前端領域表單透過 formAdapters 序列化後，呼叫 backendStorageService.saveForm 存入 GAS 後端。
 */
export class BackendStorageAdapterService implements StorageService {
  async saveSealApproval(data: SealApprovalData, formId?: string, expectedVersion?: number): Promise<{ success: boolean; id?: string; version?: number }> {
    const payload = serializeSealApproval(data, formId, expectedVersion);
    const record = await backendStorageService.saveForm(payload);
    return { success: true, id: record.formId, version: record.version };
  }

  async savePaymentRequest(data: PaymentRequestData, formId?: string, expectedVersion?: number): Promise<{ success: boolean; id?: string; version?: number }> {
    const payload = serializePaymentRequest(data, formId, expectedVersion);
    const record = await backendStorageService.saveForm(payload);
    // 請款單成功儲存後，非同步建立或補充廠商主檔與匯款帳號（若失敗不影響請款單儲存結果）
    syncVendorMasterAfterPaymentSave(data).catch((err) => {
      console.warn('[VendorSync] 後續更新廠商主檔發生非預期錯誤:', err);
    });
    return { success: true, id: record.formId, version: record.version };
  }

  saveHistoricalPaymentRequest(data: PaymentRequestData): Promise<FormRecord> {
    return backendStorageService.saveForm({ ...serializePaymentRequest(data), historicalPayment: true });
  }
}

// 保留既有名稱以維持相容性，但在 Phase 2B-2C 正式實例化後端適配器
export const storageService = new BackendStorageAdapterService();
export const LocalStorageService = BackendStorageAdapterService;
