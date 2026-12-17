import { backendClient } from './backendClient';
import { base64ToBlob, blobToBase64 } from '../utils/fileBlob';
import { ATTACHMENT_CHUNK_SIZE, GENERAL_ATTACHMENT_MAX, GENERAL_MIMES } from '../models/attachments';
import type { AttachmentFileInfo, FormAttachment, PendingAttachment, PendingAttachmentRetry } from '../models/attachments';

export const ATTACHMENT_CONFLICT = '表單版本已更新，請重新載入最新版後重新加入附件。';
export const ATTACHMENT_PARTIAL_FAILURE = '表單與正式文件已儲存完成，但部分附件尚未上傳成功。';

/** 附件下載同時進行的分塊數（每塊各自經過 Vercel → GAS，並行可大幅縮短總時間） */
const DOWNLOAD_CONCURRENCY = 4;
/** 同時上傳的附件數（同一附件內的分塊必須依序上傳） */
const UPLOAD_CONCURRENCY = 2;

/** 以固定並行數執行工作，保留結果順序；任何一個失敗即整體失敗 */
async function runWithConcurrency<T>(count: number, limit: number, task: (index: number) => Promise<T>): Promise<T[]> {
  const results = new Array<T>(count);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < count) {
      const index = next++;
      try {
        results[index] = await task(index);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, count) }, worker));
  return results;
}

export async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

export function generalAttachment(file: File): PendingAttachment {
  const extension = file.name.split('.').pop()?.toLowerCase() || '';
  const mime = GENERAL_MIMES[extension];
  if (!mime || /[\\/\x00-\x1f]/.test(file.name) || file.name.length > 180) throw new Error('不支援的附件格式或檔名。');
  if (!file.size || file.size > GENERAL_ATTACHMENT_MAX) throw new Error('一般附件單檔須大於 0 且不超過 10 MB。');
  return { attachmentId: `ATT-${crypto.randomUUID()}`, type: 'general', displayName: file.name,
    metadata: null, files: [{ key: 'primary', fileName: file.name, blob: file.slice(0, file.size, mime) }], status: 'pending' };
}

export async function uploadAttachment(formId: string, version: number, attachment: PendingAttachment,
  onProgress?: (fraction: number) => void): Promise<void> {
  const identity = { formId, expectedVersion: version, attachmentId: attachment.attachmentId };
  const files: AttachmentFileInfo[] = [];
  for (const file of attachment.files) {
    files.push({ key: file.key, fileName: file.fileName, mimeType: file.blob.type, size: file.blob.size, sha256: await sha256(file.blob) });
  }
  const begun = await backendClient.request<{ published: boolean }>('beginFormAttachmentUpload', {
    ...identity, type: attachment.type, displayName: attachment.displayName, metadata: attachment.metadata, files,
  });
  if (begun.published) return;
  // 進度：資料分塊佔 95%，最後 5% 留給伺服器端完成確認
  const totalBytes = attachment.files.reduce((sum, file) => sum + file.blob.size, 0) || 1;
  let sentBytes = 0;
  onProgress?.(0.02);
  for (const file of attachment.files) {
    for (let offset = 0, index = 0; offset < file.blob.size; offset += ATTACHMENT_CHUNK_SIZE, index++) {
      const chunk = file.blob.slice(offset, offset + ATTACHMENT_CHUNK_SIZE);
      await backendClient.request('uploadFormAttachmentChunk', {
        ...identity, fileKey: file.key, index, base64: await blobToBase64(chunk), chunkSha256: await sha256(chunk),
      });
      sentBytes += chunk.size;
      onProgress?.(Math.max(0.02, (sentBytes / totalBytes) * 0.95));
    }
    await backendClient.request('finalizeFormAttachmentFile', { ...identity, fileKey: file.key });
  }
  await backendClient.request('finalizeFormAttachment', identity);
}

export async function retryAttachments(retry: PendingAttachmentRetry,
  onChange: (attachments: PendingAttachment[]) => void): Promise<PendingAttachment[]> {
  let remaining = retry.attachments;
  const queue = [...retry.attachments];
  // 各附件互相獨立，限量並行上傳；每個附件的成功或失敗各自記錄，不會中斷其他附件。
  const worker = async () => {
    for (let attachment = queue.shift(); attachment; attachment = queue.shift()) {
      const id = attachment.attachmentId;
      remaining = remaining.map(a => a.attachmentId === id ? { ...a, status: 'uploading', error: undefined, progress: 0 } : a);
      onChange(remaining);
      try {
        await uploadAttachment(retry.formId, retry.version, attachment, fraction => {
          remaining = remaining.map(a => a.attachmentId === id && a.status === 'uploading' ? { ...a, progress: fraction } : a);
          onChange(remaining);
        });
        remaining = remaining.filter(a => a.attachmentId !== id);
      } catch (error) {
        const conflict = (error as { code?: string }).code === 'VERSION_CONFLICT';
        const message = conflict ? ATTACHMENT_CONFLICT : error instanceof Error ? error.message : '附件上傳失敗，請重試。';
        remaining = remaining.map(a => a.attachmentId === id ? { ...a, status: 'failed', error: message, progress: undefined } : a);
      }
      onChange(remaining);
    }
  };
  await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, queue.length) }, worker));
  return remaining;
}

export function listFormAttachments(formId: string, version: number): Promise<FormAttachment[]> {
  return backendClient.request('listFormAttachments', { formId, version });
}
export function cancelFormAttachmentUpload(formId: string, expectedVersion: number, attachmentId: string): Promise<{ cancelled: boolean }> {
  return backendClient.request('cancelFormAttachmentUpload', { formId, expectedVersion, attachmentId });
}

export async function downloadAttachment(formId: string, version: number, attachmentId: string): Promise<{ blob: Blob; fileName: string }> {
  const identity = { formId, version, attachmentId };
  const info = await backendClient.request<AttachmentFileInfo & { chunkCount: number }>('getFormAttachmentFileInfo', identity);
  const chunks = await runWithConcurrency(info.chunkCount, DOWNLOAD_CONCURRENCY, async index => {
    const chunk = await backendClient.request<{ base64: string; index: number }>('getFormAttachmentFileChunk', { ...identity, index });
    if (chunk.index !== index) throw new Error('附件分塊順序錯誤。');
    return base64ToBlob(chunk.base64, info.mimeType);
  });
  const blob = new Blob(chunks, { type: info.mimeType });
  if (blob.size !== info.size || await sha256(blob) !== info.sha256) throw new Error('附件下載不完整，請重試。');
  return { blob, fileName: info.fileName };
}
