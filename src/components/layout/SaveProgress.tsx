import React from 'react';
import { Check, Circle, Loader2, X } from 'lucide-react';

export type SaveStepState = 'pending' | 'active' | 'done' | 'failed';

export interface SaveStep {
  key: string;
  label: string;
  state: SaveStepState;
  /** 已完成或失敗步驟的耗時（毫秒） */
  ms?: number;
}

export interface SaveProgressState {
  formType: 'seal' | 'payment';
  steps: SaveStep[];
  /** 整體耗時（全部結束後才有值） */
  totalMs?: number;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;

/** 存檔流程的步驟進度與各步驟耗時 */
export const SaveProgress: React.FC<{ progress: SaveProgressState }> = ({ progress }) => (
  <div className="mx-auto mb-2 flex max-w-5xl flex-wrap items-center gap-x-1.5 gap-y-1 text-xs" aria-label="存檔進度">
    {progress.steps.map((step, index) => (
      <React.Fragment key={step.key}>
        {index > 0 && <span aria-hidden="true" className="text-slate-300">›</span>}
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${
            step.state === 'done' ? 'bg-emerald-50 text-emerald-800'
              : step.state === 'active' ? 'bg-blue-50 text-blue-800 font-semibold'
              : step.state === 'failed' ? 'bg-red-50 text-red-800'
              : 'bg-slate-100 text-slate-500'
          }`}
        >
          {step.state === 'done' ? <Check aria-hidden="true" className="h-3 w-3" />
            : step.state === 'active' ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin" />
            : step.state === 'failed' ? <X aria-hidden="true" className="h-3 w-3" />
            : <Circle aria-hidden="true" className="h-3 w-3" />}
          {step.label}
          {step.ms !== undefined && <span className="tabular-nums opacity-75">{seconds(step.ms)}</span>}
        </span>
      </React.Fragment>
    ))}
    {progress.totalMs !== undefined && (
      <span className="ml-1 font-semibold tabular-nums text-slate-700">共 {seconds(progress.totalMs)}</span>
    )}
  </div>
);
