import React from 'react';
import {
  Building2,
  CalendarDays,
  Coins,
  Database,
  FileText,
  FolderKanban,
  FolderTree,
  History,
  Receipt,
  Stamp,
  TableProperties,
  Wallet,
} from 'lucide-react';

export type FormTab = 'seal' | 'payment' | 'claims' | 'records' | 'master';
export type NavigationTarget =
  | { tab: 'seal' }
  | { tab: 'payment' }
  | { tab: 'records' }
  | { tab: 'claims'; section: 'cycle' | 'summary' | 'historical' }
  | { tab: 'master'; section: 'projects' | 'subprojects' | 'budgets' | 'vendors' };

interface Props {
  activeTab: FormTab;
  claimSection?: 'cycle' | 'summary';
  historicalPayment?: boolean;
  masterSection?: 'projects' | 'subprojects' | 'budgets' | 'vendors';
  onChange: (target: NavigationTarget) => void;
}

const topLevelClass = (active: boolean) => `flex min-w-0 flex-col items-center justify-center gap-1 px-0.5 py-2 text-center text-[11px] font-medium leading-tight transition-colors border-b-2 -mb-px sm:flex-row sm:shrink-0 sm:gap-2 sm:whitespace-nowrap sm:px-5 sm:py-2.5 sm:text-sm ${
  active
    ? 'border-blue-600 text-blue-600 bg-blue-50/50 rounded-t-lg'
    : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-t-lg'
}`;

const childClass = (active: boolean) => `flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors ${
  active ? 'bg-blue-100 text-blue-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
}`;

export const TabNav: React.FC<Props> = ({ activeTab, claimSection = 'cycle', historicalPayment = false, masterSection = 'projects', onChange }) => {
  const claimsActive = activeTab === 'claims' || historicalPayment;
  const paymentActive = activeTab === 'payment' && !historicalPayment;
  return (
    <nav aria-label="主要導覽" className="sticky top-16 z-20 rounded-t-2xl border-b border-slate-200 bg-white">
      <div className="grid grid-cols-5 items-stretch px-1 pt-1 sm:flex sm:px-4 sm:pt-2.5">
        <button type="button" onClick={() => onChange({ tab: 'seal' })} aria-current={activeTab === 'seal' ? 'page' : undefined} className={topLevelClass(activeTab === 'seal')}>
          <Stamp className="w-4 h-4 flex-shrink-0" />
          <span>用印／簽呈</span>
        </button>

        <button type="button" onClick={() => onChange({ tab: 'payment' })} aria-current={paymentActive ? 'page' : undefined} className={topLevelClass(paymentActive)}>
          <Receipt className="w-4 h-4 flex-shrink-0" />
          <span>請款單</span>
        </button>

        <button type="button" onClick={() => onChange({ tab: 'claims', section: claimSection })} aria-current={claimsActive ? 'page' : undefined} className={topLevelClass(claimsActive)}>
          <Wallet className="w-4 h-4 flex-shrink-0" />
          <span>請款管理</span>
        </button>

        <button type="button" onClick={() => onChange({ tab: 'records' })} aria-current={activeTab === 'records' ? 'page' : undefined} className={topLevelClass(activeTab === 'records')}>
          <FileText className="w-4 h-4 flex-shrink-0" />
          <span>表單紀錄</span>
        </button>

        <button type="button" onClick={() => onChange({ tab: 'master', section: masterSection })} aria-current={activeTab === 'master' ? 'page' : undefined} className={topLevelClass(activeTab === 'master')}>
          <Database className="w-4 h-4 flex-shrink-0" />
          <span>主檔管理</span>
        </button>
      </div>

      {claimsActive && (
        <div className="flex flex-wrap items-center gap-1 px-2 pb-2 pt-1 sm:px-6" aria-label="請款管理子選單">
          <button type="button" onClick={() => onChange({ tab: 'claims', section: 'cycle' })} aria-current={!historicalPayment && claimSection === 'cycle' ? 'page' : undefined} className={childClass(!historicalPayment && claimSection === 'cycle')}>
            <CalendarDays className="w-3.5 h-3.5" />
            <span>請款週期</span>
          </button>
          <button type="button" onClick={() => onChange({ tab: 'claims', section: 'summary' })} aria-current={!historicalPayment && claimSection === 'summary' ? 'page' : undefined} className={childClass(!historicalPayment && claimSection === 'summary')}>
            <TableProperties className="w-3.5 h-3.5" />
            <span>請款總表</span>
          </button>
          <button type="button" onClick={() => onChange({ tab: 'claims', section: 'historical' })} aria-current={historicalPayment ? 'page' : undefined} className={childClass(historicalPayment)}>
            <History className="w-3.5 h-3.5" />
            <span>補登舊年度請款</span>
          </button>
        </div>
      )}

      {activeTab === 'master' && (
        <div className="flex flex-wrap items-center gap-1 px-2 pb-2 pt-1 sm:px-6" aria-label="主檔管理子選單">
          <button type="button" onClick={() => onChange({ tab: 'master', section: 'projects' })} aria-current={masterSection === 'projects' ? 'page' : undefined} className={childClass(masterSection === 'projects')}>
            <FolderKanban className="w-3.5 h-3.5" />
            <span>專案主檔</span>
          </button>
          <button type="button" onClick={() => onChange({ tab: 'master', section: 'subprojects' })} aria-current={masterSection === 'subprojects' ? 'page' : undefined} className={childClass(masterSection === 'subprojects')}>
            <FolderTree className="w-3.5 h-3.5" />
            <span>分案主檔</span>
          </button>
          <button type="button" onClick={() => onChange({ tab: 'master', section: 'budgets' })} aria-current={masterSection === 'budgets' ? 'page' : undefined} className={childClass(masterSection === 'budgets')}>
            <Coins className="w-3.5 h-3.5" />
            <span>預算項目</span>
          </button>
          <button type="button" onClick={() => onChange({ tab: 'master', section: 'vendors' })} aria-current={masterSection === 'vendors' ? 'page' : undefined} className={childClass(masterSection === 'vendors')}>
            <Building2 className="w-3.5 h-3.5" />
            <span>廠商主檔</span>
          </button>
        </div>
      )}
    </nav>
  );
};
