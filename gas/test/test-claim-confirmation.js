/**
 * 前期請款結果確認：setFormStatuses 批次標記成功／退回、退回不計預算、重存時狀態規則。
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

const company = '[CONFIRM] 公司';
const project = context.handleSaveProject({ company, projectName: '[CONFIRM] 專案' });
const sub = context.handleSaveSubProject({ projectId: project.projectId, subProjectName: 'A棟' });
const vendor = context.handleSaveVendor({ vendorName: '[CONFIRM] 工程行', isActive: true });
const budget = context.handleSaveBudgetItem({
  year: 2026, projectId: project.projectId, company, projectName: project.projectName,
  subProjectId: sub.subProjectId, itemName: '結構', budgetAmount: 1000, status: 'active',
});

const form = (amount, installment, extra = {}) => ({
  formType: 'payment_request', company, year: 2026, projectId: project.projectId, projectName: project.projectName,
  subProjectId: sub.subProjectId, subProjectName: 'A棟', vendorId: vendor.vendorId, vendorName: vendor.vendorName,
  budgetType: 'budgeted', budgetItemId: budget.budgetItemId, status: 'submitted', amount,
  payloadJson: JSON.stringify({ applyDate: '2026-11-10', installment, currentAmount: String(amount), budgetItemId: budget.budgetItemId }),
  ...extra,
});

const first = context.handleSaveForm(form(400, '1'));
const second = context.handleSaveForm(form(500, '2'));
const statusOf = (formId) => context.handleGetForm({ formId, year: 2026 }).status;

check(/超過可用預算/.test(errorOf(() => context.handleSaveForm(form(200, '3')))), 'submitted claims consume budget (900/1000)');

const result = context.handleSetFormStatuses({ items: [
  { formId: first.formId, status: 'approved' },
  { formId: second.formId, status: 'rejected' },
] });
check(result.length === 2, 'setFormStatuses returns updated items');
check(statusOf(first.formId) === 'approved' && statusOf(second.formId) === 'rejected', 'statuses are written');
check(Number(context.handleGetForm({ formId: second.formId, year: 2026 }).version) === Number(second.version), 'version is not bumped');
check(errorOf(() => context.handleSaveForm(form(200, '3'))) === '', 'rejected claim no longer consumes budget');

check(/無效的請款結果/.test(errorOf(() => context.handleSetFormStatuses({ items: [{ formId: first.formId, status: 'paid' }] }))), 'only approved/rejected allowed');
check(/找不到表單/.test(errorOf(() => context.handleSetFormStatuses({ items: [
  { formId: first.formId, status: 'rejected' }, { formId: 'FRM-2026-99999', status: 'approved' },
] }))), 'unknown formId rejects batch');
check(statusOf(first.formId) === 'approved', 'failed batch writes nothing');
check(/重複/.test(errorOf(() => context.handleSetFormStatuses({ items: [
  { formId: first.formId, status: 'approved' }, { formId: first.formId, status: 'rejected' },
] }))), 'duplicate formId rejected');
check(/請提供/.test(errorOf(() => context.handleSetFormStatuses({ items: [] }))), 'empty items rejected');

// 重存：approved 不被改回 submitted；rejected 重存視為重新送出。
const reloadFirst = context.handleGetForm({ formId: first.formId, year: 2026 });
context.handleSaveForm(form(400, '1', { formId: first.formId, expectedVersion: Number(reloadFirst.version) }));
check(statusOf(first.formId) === 'approved', 're-saving an approved claim keeps approved');
const reloadSecond = context.handleGetForm({ formId: second.formId, year: 2026 });
context.handleSaveForm(form(100, '2', { formId: second.formId, expectedVersion: Number(reloadSecond.version) }));
check(statusOf(second.formId) === 'submitted', 're-saving a rejected claim resubmits it');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
