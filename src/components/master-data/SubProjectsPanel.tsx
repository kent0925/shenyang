import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Edit2, FolderTree, Loader2, Plus, RefreshCw } from 'lucide-react';
import { backendStorageService } from '../../services/backendStorage';
import type { FinancialSummary, Project, SubProject } from '../../models/backend';
import { formatCurrency } from '../../utils/format';
import { MasterSearch, masterAddButtonClass, masterToolbarClass } from './MasterSearch';

export const SubProjectsPanel: React.FC = () => {
  const [projects, setProjects] = useState<Project[]>([]);
  const [items, setItems] = useState<SubProject[]>([]);
  const [financialSummary, setFinancialSummary] = useState<FinancialSummary | null>(null);
  const [query, setQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [editing, setEditing] = useState<SubProject | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState({ projectId: '', subProjectName: '', status: 'active' });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const [projectList, subList, summary] = await Promise.all([
        backendStorageService.listProjects(),
        backendStorageService.listSubProjects(),
        backendStorageService.getFinancialSummary().catch(() => null),
      ]);
      setProjects(projectList); setItems(subList); setFinancialSummary(summary);
    } catch { setError('載入分案資料失敗，請稍後再試。'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.projectId, p.projectName])), [projects]);
  const filtered = useMemo(() => items.filter((item) => {
    const text = `${item.subProjectId} ${item.subProjectName} ${projectNames.get(item.projectId) || ''}`.toLowerCase();
    return (!query || text.includes(query.toLowerCase())) && (!projectFilter || item.projectId === projectFilter) && (!statusFilter || item.status === statusFilter);
  }), [items, projectNames, projectFilter, query, statusFilter]);

  const openCreate = () => { setEditing(null); setForm({ projectId: projectFilter, subProjectName: '', status: 'active' }); setError(null); setModalOpen(true); };
  const openEdit = (item: SubProject) => { setEditing(item); setForm({ projectId: item.projectId, subProjectName: item.subProjectName, status: item.status || 'active' }); setError(null); setModalOpen(true); };
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); if (!form.projectId || !form.subProjectName.trim()) { setError('請選擇專案並填寫分案名稱。'); return; }
    setSaving(true); setError(null);
    try {
      const saved = await backendStorageService.saveSubProject({ ...form, subProjectName: form.subProjectName.trim(), subProjectId: editing?.subProjectId });
      setItems((prev) => editing ? prev.map((x) => x.subProjectId === saved.subProjectId ? saved : x) : [saved, ...prev]);
      setEditing(null); setModalOpen(false); setSuccess('分案已儲存。'); setTimeout(() => setSuccess(null), 2500);
    } catch (err: any) { setError(err?.safeMessage || err?.message || '儲存分案失敗，請確認專案關聯。'); }
    finally { setSaving(false); }
  };

  return (
    <div className="space-y-4">
      <div className={masterToolbarClass}>
        <MasterSearch value={query} onChange={setQuery} label="搜尋分案主檔" placeholder="搜尋分案編號、名稱或專案" />
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <select aria-label="依主專案篩選分案" className="min-w-0 rounded-lg border border-slate-300 px-2 py-2 text-sm" value={projectFilter} onChange={event => setProjectFilter(event.target.value)}>
            <option value="">全部專案</option>
            {projects.map(project => <option key={project.projectId} value={project.projectId}>{project.projectName}</option>)}
          </select>
          <select aria-label="依狀態篩選分案" className="min-w-0 rounded-lg border border-slate-300 px-2 py-2 text-sm" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
            <option value="">全部狀態</option><option value="active">進行中</option><option value="closed">已結案</option>
          </select>
          <button type="button" onClick={load} disabled={loading} className="inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm disabled:opacity-50">
            <RefreshCw aria-hidden="true" className="h-4 w-4" />重新整理
          </button>
          <button type="button" onClick={openCreate} className={masterAddButtonClass}><Plus aria-hidden="true" className="h-4 w-4" />新增分案</button>
        </div>
      </div>
      {success && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{success}</p>}
      {error && !modalOpen && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        {loading ? (
          <p role="status" className="flex items-center justify-center gap-2 p-8 text-sm"><Loader2 className="h-5 w-5 animate-spin" />載入分案中…</p>
        ) : !filtered.length ? (
          <p className="p-8 text-center text-sm text-slate-600">{query || projectFilter || statusFilter ? '沒有符合篩選條件的分案。' : '目前沒有分案。'}</p>
        ) : (
          <table role="table" className="block w-full text-left text-sm md:table">
            <thead className="hidden bg-slate-50 text-slate-600 md:table-header-group">
              <tr>
                <th className="p-3">分案</th><th className="p-3">所屬專案</th>
                <th className="p-3 text-right">分案總預算</th><th className="p-3 text-right">累計請款</th><th className="p-3 text-right">剩餘預算</th>
                <th className="p-3">狀態</th><th className="p-3">操作</th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="block divide-y divide-slate-100 md:table-row-group">
              {filtered.map(item => {
                const amounts = financialSummary?.subProjects[item.subProjectId];
                return (
                  <tr role="row" key={item.subProjectId} className="grid grid-cols-3 gap-2 p-3.5 md:table-row md:p-0">
                    <td role="cell" className="col-span-2 min-w-0 break-words font-semibold text-slate-900 md:p-3">
                      {item.subProjectName}<span className="block font-mono text-xs font-normal text-slate-500">{item.subProjectId}</span>
                    </td>
                    <td role="cell" className="order-2 col-span-3 text-xs text-slate-600 md:p-3 md:text-sm">{projectNames.get(item.projectId) || item.projectId}</td>
                    {[
                      ['總預算', amounts?.totalBudget],
                      ['累計請款', amounts?.claimedAmount],
                      ['剩餘預算', amounts?.remainingBudget],
                    ].map(([label, amount]) => (
                      <td role="cell" key={label} className="order-3 min-w-0 break-words rounded-md bg-slate-50 p-2 tabular-nums md:bg-transparent md:p-3 md:text-right">
                        <span className="block text-xs text-slate-600 md:hidden">{label}</span>
                        <span className={label === '剩餘預算' ? 'font-semibold text-blue-700' : 'text-slate-900'}>{amount === undefined ? '—' : formatCurrency(amount)}</span>
                      </td>
                    ))}
                    <td role="cell" className="text-right md:p-3 md:text-left"><span className="whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs">{item.status === 'active' ? '進行中' : '已結案'}</span></td>
                    <td role="cell" className="order-4 col-span-3 md:p-3">
                      <button type="button" onClick={() => openEdit(item)} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-blue-200 px-3 font-medium text-blue-700 md:border-0 md:px-0">
                        <Edit2 aria-hidden="true" className="h-3.5 w-3.5" />編輯分案
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form role="dialog" aria-modal="true" aria-labelledby="subproject-dialog-title" onSubmit={save} className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-xl bg-white p-4 sm:p-6">
            <h3 id="subproject-dialog-title" className="flex gap-2 font-bold"><FolderTree className="h-5 w-5 text-blue-600" />{editing ? '編輯分案' : '新增分案'}</h3>
            <label className="block text-sm">所屬主專案
              <select className="mt-1 w-full rounded-lg border p-2" value={form.projectId} disabled={!!editing || saving} onChange={event => setForm({ ...form, projectId: event.target.value })}>
                <option value="">請選擇主專案</option>
                {projects.filter(project => editing || project.status === 'active').map(project => <option key={project.projectId} value={project.projectId}>{project.projectName}（{project.company}）</option>)}
              </select>
            </label>
            <label className="block text-sm">分案名稱
              <input className="mt-1 w-full rounded-lg border p-2" value={form.subProjectName} disabled={saving} onChange={event => setForm({ ...form, subProjectName: event.target.value })} />
            </label>
            <label className="block text-sm">狀態
              <select className="mt-1 w-full rounded-lg border p-2" value={form.status} disabled={saving} onChange={event => setForm({ ...form, status: event.target.value })}>
                <option value="active">進行中</option><option value="closed">已結案</option>
              </select>
            </label>
            <p className="text-xs text-slate-600">有剩餘預算的分案仍可結案。</p>
            {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-700">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="rounded-lg px-3 py-2 text-sm text-slate-700"
                onClick={() => { setEditing(null); setModalOpen(false); setForm({ projectId: '', subProjectName: '', status: 'active' }); }}>取消</button>
              <button type="submit" disabled={saving} className={masterAddButtonClass}>{saving ? '儲存中…' : '儲存'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
