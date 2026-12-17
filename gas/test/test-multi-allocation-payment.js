/**
 * 一張請款單合併多個分案：後端預算驗證、分案驗證、報表拆分與 listForms 分案篩選。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createGasEnvironment } from './gas-mock.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = ['Config.gs', 'Schema.gs', 'Utils.gs', 'IdService.gs', 'ApiService.gs', 'DatabaseService.gs', 'YearService.gs', 'Code.gs'];
const env = createGasEnvironment({ DRIVE_ROOT_FOLDER_ID: 'root', CURRENT_YEAR: '2026', SCHEMA_VERSION: '1' });
const context = vm.createContext({ ...env, Date, console });
for (const file of files) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
const ss = env.SpreadsheetApp.create('master');
env.PropertiesService.getScriptProperties().setProperty('MASTER_SPREADSHEET_ID', ss.getId());
context.getMasterDatabase();

let passed = 0; let failed = 0;
const check = (ok, name) => { if (ok) { passed++; console.log(`[PASS] ${name}`); } else { failed++; console.error(`[FAIL] ${name}`); } };
const errorOf = (fn) => { try { fn(); return ''; } catch (e) { return `${e.code || ''} ${e.message || ''}`; } };

const company = '[MULTI] 公司';
const project = context.handleSaveProject({ company, projectName: '[MULTI] 專案' });
const other = context.handleSaveProject({ company, projectName: '[MULTI] 其他專案' });
const subA = context.handleSaveSubProject({ projectId: project.projectId, subProjectName: 'A棟' });
const subB = context.handleSaveSubProject({ projectId: project.projectId, subProjectName: 'B棟' });
const otherSub = context.handleSaveSubProject({ projectId: other.projectId, subProjectName: '他案分案' });
const vendor = context.handleSaveVendor({ vendorName: '[MULTI] 工程行', isActive: true });
const budgetOf = (sub, amount) => context.handleSaveBudgetItem({
  year: 2026, projectId: project.projectId, company, projectName: project.projectName,
  subProjectId: sub.subProjectId, itemName: `${sub.subProjectName} 結構`, budgetAmount: amount, status: 'active',
});
const budgetA = budgetOf(subA, 1000);
const budgetB = budgetOf(subB, 500);

function multiForm({ mainAmount = 300, extraAmount = 200, extra = {}, amount, budgetType = 'budgeted', status = 'submitted', formId, expectedVersion } = {}) {
  const extraAllocation = {
    subProjectId: subB.subProjectId, subProjectName: 'B棟',
    budgetItemId: budgetType === 'budgeted' ? budgetB.budgetItemId : '', budgetItemName: 'B棟 結構',
    installment: '1', currentAmount: String(extraAmount), ...extra,
  };
  return {
    formType: 'payment_request', company, year: 2026, projectId: project.projectId, projectName: project.projectName,
    subProjectId: subA.subProjectId, subProjectName: 'A棟', vendorId: vendor.vendorId, vendorName: vendor.vendorName,
    budgetType, budgetItemId: budgetType === 'budgeted' ? budgetA.budgetItemId : '', status,
    amount: amount ?? mainAmount + Number(extraAllocation.currentAmount),
    ...(formId ? { formId, expectedVersion } : {}),
    payloadJson: JSON.stringify({
      applyDate: '2026-12-10', currentAmount: String(mainAmount), budgetType,
      budgetItemId: budgetType === 'budgeted' ? budgetA.budgetItemId : '', budgetItemName: 'A棟 結構',
      extraAllocations: [extraAllocation],
    }),
  };
}

// 1. Utils 拆分
const parts = context.getPaymentAllocationParts(multiForm());
check(parts.length === 2 && parts[0].amount === 300 && parts[1].amount === 200 && parts[1].budgetItemId === budgetB.budgetItemId, 'getPaymentAllocationParts splits main + extra');
check(context.getPaymentAllocationParts({ subProjectId: 'S', budgetItemId: 'B', amount: 9, payloadJson: '{}' }).length === 1, 'single-allocation form stays one part');

// 2. 正常儲存
const saved = context.handleSaveForm(multiForm());
check(Boolean(saved.formId) && Number(saved.amount) === 500, 'multi-allocation form saves with total amount');

// 3. 預算各自計算：B 剩 300，再請 350 應被擋；A 剩 700，請 600 OK
check(/超過可用預算/.test(errorOf(() => context.handleSaveForm(multiForm({ mainAmount: 100, extraAmount: 350 })))), 'extra allocation over its own budget is rejected');
check(errorOf(() => context.handleSaveForm(multiForm({ mainAmount: 600, extraAmount: 100, status: 'draft' }))) === '', 'main budget only counts main part of other forms');

// 4. 編輯既有單排除自身
const editable = context.handleSaveForm(multiForm({ mainAmount: 100, extraAmount: 100, status: 'draft' }));
check(errorOf(() => context.handleSaveForm(multiForm({ mainAmount: 100, extraAmount: 300, formId: editable.formId, expectedVersion: Number(editable.version) }))) === '', 'editing excludes own allocations from usage');

// 5. 分案驗證
check(/VALIDATION_ERROR/.test(errorOf(() => context.handleSaveForm(multiForm({ extra: { subProjectId: otherSub.subProjectId, budgetItemId: '' }, budgetType: 'unbudgeted' })))), 'extra sub-project from another project is rejected');
check(/重複/.test(errorOf(() => context.handleSaveForm(multiForm({ extra: { subProjectId: subA.subProjectId, budgetItemId: budgetA.budgetItemId } })))), 'duplicate sub-project + budget item rejected');
check(/合計不符/.test(errorOf(() => context.handleSaveForm(multiForm({ amount: 999 })))), 'amount must equal allocation total');
check(/預算項目/.test(errorOf(() => context.handleSaveForm(multiForm({ extra: { budgetItemId: '' } })))), 'budgeted extra allocation requires budget item');
check(/大於 0/.test(errorOf(() => context.handleSaveForm(multiForm({ extraAmount: 0 })))), 'extra allocation amount must be > 0');
check(errorOf(() => context.handleSaveForm(multiForm({ budgetType: 'unbudgeted' }))) === '', 'unbudgeted multi-allocation form saves');

// 6. listForms 依分案篩選會找到合併單
const listedB = context.listFormsForYear(2026, { formType: 'payment_request', subProjectId: subB.subProjectId });
check(listedB.some(f => f.formId === saved.formId), 'listForms sub-project filter matches extra allocation');

// 7. 財務摘要依分案拆開（已送審：saved A300/B200、editable A100/B300）
const summary = context.handleGetFinancialSummary({});
check(summary.budgetItems[budgetA.budgetItemId].claimedAmount === 400, 'financial summary: budget A counts only main parts');
check(summary.budgetItems[budgetB.budgetItemId].claimedAmount === 500, 'financial summary: budget B counts only extra parts');
check(summary.subProjects[subB.subProjectId].claimedAmount === 500, 'financial summary: sub-project B claimed');
check(summary.projects[project.projectId].claimedAmount === 900, 'financial summary: project total');

console.log(`\nMulti-allocation payment GAS tests: ${passed}/${passed + failed} PASS`);
if (failed) process.exitCode = 1;
