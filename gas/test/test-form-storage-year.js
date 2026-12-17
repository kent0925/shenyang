import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createGasEnvironment } from './gas-mock.js';

// In-memory Sheets/Drive only; never writes to a deployed backend.
const env = createGasEnvironment({ DRIVE_ROOT_FOLDER_ID: 'root', CURRENT_YEAR: '2026', SCHEMA_VERSION: '1' });
const context = vm.createContext({ ...env, Date, console });
for (const file of ['Config.gs', 'Schema.gs', 'Utils.gs', 'IdService.gs', 'ApiService.gs', 'DatabaseService.gs', 'YearService.gs', 'Code.gs']) {
  vm.runInContext(fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8'), context, { filename: file });
}
const master = env.SpreadsheetApp.create('master');
env.PropertiesService.getScriptProperties().setProperty('MASTER_SPREADSHEET_ID', master.getId());
context.getMasterDatabase();
const project = context.handleSaveProject({ company: 'Test company', projectName: 'Test project' });
const sub = context.handleSaveSubProject({ projectId: project.projectId, subProjectName: 'Test subproject' });
const budget = context.handleSaveBudgetItem({ year: 2026, company: project.company, projectName: project.projectName,
  projectId: project.projectId, subProjectId: sub.subProjectId, itemName: 'Test budget', budgetAmount: 1000 });

const taxId = '00830863';
const vendorsSheet = master.getSheetByName(context.SHEETS.VENDORS);
const vendorTaxIdCol = context.SCHEMAS[context.SHEETS.VENDORS].columns.findIndex(col => col.key === 'taxId') + 1;
vendorsSheet.coerceTaxIdColumns.add(vendorTaxIdCol);
const vendor = context.handleSaveVendor({ vendorName: 'Tax ID test vendor', taxId });
const vendorTaxIdCell = vendorsSheet.getRange(2, vendorTaxIdCol);
assert.equal(vendorTaxIdCell.getValues()[0][0], taxId);
vendorTaxIdCell.setValue(830863);
assert.equal(context.handleListVendors({})[0].taxId, taxId);
context.handleSaveVendor({ vendorId: vendor.vendorId, vendorName: vendor.vendorName });
assert.equal(vendorTaxIdCell.getValues()[0][0], taxId);

const formsSheet = context.getYearDatabase(2026).getSheetByName(context.SHEETS.FORMS);
const formTaxIdCol = context.SCHEMAS[context.SHEETS.FORMS].columns.findIndex(col => col.key === 'vendorTaxId') + 1;
formsSheet.coerceTaxIdColumns.add(formTaxIdCol);

for (const formType of ['seal_approval', 'payment_request']) {
  const input = {
    formType, company: project.company, year: 2026, status: 'submitted', amount: 100,
    projectId: project.projectId, subProjectId: sub.subProjectId,
    budgetType: 'budgeted', budgetItemId: budget.budgetItemId,
    vendorTaxId: formType === 'payment_request' ? taxId : undefined,
    payloadJson: JSON.stringify({ applyDate: '2026-12-31', subject: 'Original' }),
  };
  const original = context.handleSaveForm(input);
  const taxIdCell = formsSheet.getRange(formsSheet.getLastRow(), formTaxIdCol);
  if (formType === 'payment_request') {
    assert.equal(taxIdCell.getValues()[0][0], taxId);
    taxIdCell.setValue(830863);
    assert.equal(context.handleGetForm({ formId: original.formId }).vendorTaxId, taxId);
    assert.equal(context.handleListForms({ year: 2026, formType })[0].vendorTaxId, taxId);
    context.updateFormArchivedFileIds(2026, original.formId, 'excel-id', 'pdf-id');
    assert.equal(taxIdCell.getValues()[0][0], taxId);
  }
  const listPeriodIds = () => Array.from(context.handleListBillingPeriods({}), period => period.billingPeriodId);
  const periodIds = listPeriodIds();
  // Simulate an older client that sends the edited date's year to the backend.
  const updated = context.handleSaveForm({ ...input, formId: original.formId, expectedVersion: 1, year: 2027,
    payloadJson: JSON.stringify({ applyDate: '2027-06-01', subject: 'Updated' }) });
  assert.equal(updated.formId, original.formId);
  assert.equal(updated.year, 2026);
  assert.equal(updated.version, 2);
  assert.equal(context.handleGetForm({ formId: original.formId }).payloadJson, updated.payloadJson);
  assert.equal(updated.billingPeriodId, original.billingPeriodId);
  const forms = context.handleListForms({ year: 2026, formType });
  assert.equal(forms.length, 1);
  assert.deepEqual(listPeriodIds(), periodIds);
  assert.throws(() => context.handleSaveForm({ ...input, formId: original.formId, expectedVersion: 1, year: 2027,
    payloadJson: { applyDate: '2027-11-01' } }), e => e.code === 'VERSION_CONFLICT');
  assert.deepEqual(listPeriodIds(), periodIds);
  if (formType === 'payment_request') {
    assert.equal(taxIdCell.getValues()[0][0], taxId);
    assert.throws(() => context.handleSaveForm({ ...input, formId: original.formId, expectedVersion: 2, year: 2027,
      amount: 1100, payloadJson: { applyDate: '2027-12-01' } }), e => e.code === 'VALIDATION_ERROR');
    assert.throws(() => context.handleSaveForm({ ...input, amount: 1100, payloadJson: { applyDate: '2027-12-01' } }), e => e.code === 'VALIDATION_ERROR');
    assert.deepEqual(listPeriodIds(), periodIds);
    assert.equal(context.handleGetForm({ formId: original.formId }).version, 2);
    const cleared = context.handleSaveForm({ ...input, formId: original.formId, expectedVersion: 2, vendorTaxId: '' });
    assert.equal(cleared.vendorTaxId, '');
    assert.equal(taxIdCell.getValues()[0][0], '');
  }
  console.log('PASS ' + formType + ': cross-year edit retains database, ID, billing snapshot, budget validation and version protection');
}
console.log('PASS leading-zero tax ID survives vendor/form create, legacy reads, updates, archive and clearing');
