import { useEffect, useState } from 'react';
import type { FormAttachment, PendingAttachment, PendingAttachmentRetry } from '../../models/attachments';
import { downloadAttachment, generalAttachment, listFormAttachments } from '../../services/formAttachments';
import { downloadBlob } from '../../utils/fileBlob';
import { ConstructionPhotoBuilder } from './ConstructionPhotoBuilder';

export function ArchivedAttachments({ formId, version, refresh = 0 }: { formId: string; version: number; refresh?: number }) {
  const [items, setItems] = useState<FormAttachment[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true; setItems([]); setError(''); setLoading(true);
    listFormAttachments(formId, version).then(result => { if (current) setItems(result); })
      .catch(e => { if (current) setError(e.message || '無法讀取附件。'); }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [formId, version, refresh, reload]);
  return <div className="space-y-2 text-sm">
    {loading && <p role="status">正在讀取已歸檔附件…</p>}
    {error && <p role="alert" className="text-red-700">{error} <button type="button" className="underline" onClick={() => setReload(n => n + 1)}>重新讀取</button></p>}
    {!loading && !error && !items.length && <p className="text-slate-500">此版本尚無已歸檔附件。</p>}
    {items.map(item => <div key={item.attachmentId} className="border rounded-lg p-3 flex justify-between gap-3 items-center">
      <div className="min-w-0"><p className="break-all font-medium">{item.displayName}</p>
        <p className="text-xs text-slate-500">{item.type === 'construction' ? `施工照片 · ${item.metadata?.photoCount} 張 · ${item.metadata?.constructionDate}` : '一般附件'} · v{item.addedVersion} 加入</p></div>
      <button type="button" className="text-blue-700 underline shrink-0 disabled:opacity-50" disabled={!!downloading} onClick={async () => {
        setDownloading(item.attachmentId); setError('');
        try { const result = await downloadAttachment(formId, version, item.attachmentId); downloadBlob(result.blob, result.fileName); }
        catch (e) { setError(e instanceof Error ? e.message : '附件下載失敗。'); } finally { setDownloading(''); }
      }}>{downloading === item.attachmentId ? '下載中…' : item.type === 'construction' ? '下載 PDF' : '下載'}</button>
    </div>)}
  </div>;
}

export function AttachmentSection({ formId, version, projectName, date, pending, onChange, onDiscardFailed, retry, busy, refresh }: {
  formId: string | null; version: number | null; projectName: string; date: string;
  pending: PendingAttachment[]; onChange: (items: PendingAttachment[]) => void;
  onDiscardFailed: (attachmentId: string) => void;
  retry: PendingAttachmentRetry | null; busy: boolean; refresh: number;
}) {
  const [builder, setBuilder] = useState(false);
  const [error, setError] = useState('');
  return <section aria-label="附件" className="mt-8 border-t pt-6 space-y-3">
    <h2 className="font-bold text-slate-800">附件</h2>
    <fieldset disabled={busy || builder || !!retry?.attachments.length} className="grid min-w-0 gap-2 sm:flex sm:flex-wrap">
      <label className="border rounded-lg px-3 py-2 text-sm cursor-pointer">＋ 一般附件
        <input aria-label="一般附件" type="file" className="block text-xs mt-1 max-w-full" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx,.xls,.xlsx,.xlsm" onChange={e => {
          const files = Array.from(e.target.files || []); e.target.value = ''; setError('');
          try { onChange([...pending, ...files.map(generalAttachment)]); } catch (err) { setError(err instanceof Error ? err.message : '附件格式不正確。'); }
        }} />
      </label>
      <button type="button" className="border rounded-lg px-3 py-2 text-sm disabled:opacity-50" onClick={() => setBuilder(true)}>＋ 施工照片紀錄</button>
    </fieldset>
    <p className="text-xs text-slate-500">一般附件單檔上限 10 MB；附件會在存檔並歸檔時上傳。重新整理會清除尚未存檔的附件。</p>
    {error && <p role="alert" className="text-red-700 text-sm">{error}</p>}
    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
      <h3 className="text-sm font-semibold text-slate-800">待歸檔附件</h3>
      {pending.length === 0 && <p className="text-sm text-slate-600">目前沒有待歸檔的附件。</p>}
      {pending.map(item => <div key={item.attachmentId} className="flex justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 text-sm">
        <div className="min-w-0"><p className="font-medium break-all">{item.displayName}</p>
          <p className="text-slate-500">{item.type === 'construction' ? `施工照片紀錄 · ${item.metadata?.photoCount} 張照片` : '一般附件'} · {(item.files.reduce((sum, f) => sum + f.blob.size, 0) / 1024 / 1024).toFixed(2)} MB · {item.status === 'pending' ? '待歸檔' : item.status === 'uploading' ? `上傳中${item.progress !== undefined ? ` ${Math.round(item.progress * 100)}%` : ''}` : '上傳失敗'}</p>
          {item.status === 'uploading' && (
            <div className="mt-1.5 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-slate-200" role="progressbar"
              aria-label={`${item.displayName} 上傳進度`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((item.progress ?? 0) * 100)}>
              <div className="h-full rounded-full bg-blue-600 transition-[width] duration-300" style={{ width: `${Math.round((item.progress ?? 0) * 100)}%` }} />
            </div>
          )}
          {item.error && <p role="alert" className="text-red-700">{item.error}</p>}</div>
        <button type="button" className="underline shrink-0 disabled:opacity-50" disabled={busy || item.status === 'uploading'} onClick={() => item.status === 'failed' ? onDiscardFailed(item.attachmentId) : onChange(pending.filter(a => a.attachmentId !== item.attachmentId))}>移除</button>
      </div>)}
    </div>
    {formId && version && (
      <div className="space-y-2 rounded-xl border border-slate-200 p-3">
        <h3 className="text-sm font-semibold text-slate-800">已歸檔附件</h3>
        <ArchivedAttachments formId={formId} version={version} refresh={refresh} />
      </div>
    )}
    {builder && <ConstructionPhotoBuilder projectName={projectName} date={date} onClose={() => setBuilder(false)} onAdd={item => { onChange([...pending, item]); setBuilder(false); }} />}
  </section>;
}
