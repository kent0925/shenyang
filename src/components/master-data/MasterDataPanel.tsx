/**
 * src/components/master-data/MasterDataPanel.tsx - 主檔管理主要容器面板
 *
 * 核心規範：
 * 依 App 所提供的 activeTab 顯示目前選中的主檔內容。
 */

import React from 'react';
import { ProjectsPanel } from './ProjectsPanel';
import { VendorsPanel } from './VendorsPanel';
import { BudgetItemsPanel } from './BudgetItemsPanel';
import { SubProjectsPanel } from './SubProjectsPanel';
export type MasterDataTab = 'projects' | 'subprojects' | 'budgets' | 'vendors';

const titles: Record<MasterDataTab, string> = { projects: '專案主檔', subprojects: '分案主檔', budgets: '預算項目', vendors: '廠商主檔' };

interface Props {
  activeTab: MasterDataTab;
  databaseYears: number[];
  onRefreshDatabaseYears: () => void;
}

export const MasterDataPanel: React.FC<Props> = ({ activeTab, databaseYears, onRefreshDatabaseYears }) => {
  return (
    <div className="space-y-6">
      <h2 className="text-lg font-bold text-slate-900">{titles[activeTab]}</h2>

      {activeTab === 'projects' && <ProjectsPanel />}
      {activeTab === 'subprojects' && <SubProjectsPanel />}
      {activeTab === 'vendors' && <VendorsPanel />}
      {activeTab === 'budgets' && (
        <BudgetItemsPanel databaseYears={databaseYears} onRefreshDatabaseYears={onRefreshDatabaseYears} />
      )}
    </div>
  );
};
