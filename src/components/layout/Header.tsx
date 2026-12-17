import React from 'react';
import { FileSpreadsheet, FolderOpen, PlusCircle } from 'lucide-react';
import { appVersion } from '../../utils/appVersion';

interface Props {
  onOpenSavedForm: () => void;
  onOpenNewForm: () => void;
  newFormOpensDialog: boolean;
  disabled: boolean;
}

const formActionClass = 'inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-50 sm:px-3 sm:text-sm';

export const Header: React.FC<Props> = ({ onOpenSavedForm, onOpenNewForm, newFormOpensDialog, disabled }) => {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 shadow-sm backdrop-blur supports-[backdrop-filter]:bg-white/75">
      <div className="max-w-5xl mx-auto px-3 h-16 sm:px-6 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-indigo-700 text-white shadow-sm shadow-blue-900/20 sm:h-10 sm:w-10">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-sm font-bold leading-tight tracking-tight text-slate-900 sm:text-lg">簽呈計價表單產生器</h1>
            <p className="flex items-center gap-1.5 text-[11px] leading-tight text-slate-500 sm:text-xs">
              <span className="hidden sm:inline">用印簽呈 · 請款 · 主檔管理</span>
              <span
                title={appVersion.detail}
                aria-label={`目前版本 ${appVersion.shortLabel}，建置於 ${appVersion.buildTimeText}`}
                className={`cursor-help rounded px-1.5 py-px font-mono text-[10px] sm:text-[11px] ${appVersion.isDev ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600'}`}
              >
                {appVersion.shortLabel}
              </span>
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onOpenNewForm}
            disabled={disabled}
            aria-haspopup={newFormOpensDialog ? 'dialog' : undefined}
            className={`${formActionClass} border-blue-700 bg-blue-700 text-white hover:bg-blue-800`}
          >
            <PlusCircle aria-hidden="true" className="hidden h-4 w-4 sm:block" />
            開新表單
          </button>
          <button
            type="button"
            onClick={onOpenSavedForm}
            disabled={disabled}
            aria-haspopup="dialog"
            className={`${formActionClass} border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100`}
          >
            <FolderOpen aria-hidden="true" className="hidden h-4 w-4 sm:block" />
            開啟舊表單
          </button>
        </div>
      </div>
    </header>
  );
};
