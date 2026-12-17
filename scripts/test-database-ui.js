import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';
import { createGasEnvironment } from '../gas/test/gas-mock.js';

const secret = 'database-ui-test';
const env = createGasEnvironment({ DRIVE_ROOT_FOLDER_ID: 'root', CURRENT_YEAR: '2026', API_SHARED_SECRET: secret });
const gas = vm.createContext({ ...env, Date, console });
for (const file of ['Config.gs', 'Schema.gs', 'Utils.gs', 'IdService.gs', 'ApiService.gs', 'DatabaseService.gs', 'YearService.gs', 'Code.gs']) {
  vm.runInContext(fs.readFileSync(new URL('../gas/' + file, import.meta.url), 'utf8'), gas, { filename: file });
}
const master = env.SpreadsheetApp.create('master');
env.PropertiesService.getScriptProperties().setProperty('MASTER_SPREADSHEET_ID', master.getId());
gas.getMasterDatabase();

const request = (action, payload = {}) => JSON.parse(
  gas.doPost({ postData: { contents: JSON.stringify({ secret, action, payload }) } }).getContent(),
);
const project = gas.handleSaveProject({ company: '測試公司', projectName: '測試專案' });
const subProject = gas.handleSaveSubProject({ projectId: project.projectId, subProjectName: '測試分案' });
const vendor = gas.handleSaveVendor({ vendorName: '原廠商' });
const budget = gas.handleSaveBudgetItem({
  company: project.company, projectId: project.projectId, projectName: project.projectName,
  subProjectId: subProject.subProjectId, ...vendor,
  itemName: '歷年預算', year: 2019, budgetAmount: 12000, terminatedAmount: 1000,
});
const createSeal = (year, subject) => gas.handleSaveForm({
  formType: 'seal_approval', company: project.company, year,
  payloadJson: JSON.stringify({ subject, applyDate: year + '-11-01', types: ['簽呈'] }),
});
createSeal(2026, '本年簽呈');
for (let index = 1; index <= 22; index++) {
  createSeal(2019, '往年簽呈 ' + index);
}
const yearSettings = master.getSheetByName(gas.SHEETS.YEAR_CONFIG);
yearSettings.appendRow(['2017', '', 'active']);
assert.deepEqual(request('listDatabaseYears').data, [2026, 2019]);
assert.deepEqual(request('listForms', { year: 2025 }).data, []);
assert.equal(gas.getYearDatabase(2025), null);

// A configured sheet that cannot be opened must fail the read, including the all-year financial summary.
const spreadsheetApp = env.SpreadsheetApp;
const openById = spreadsheetApp.openById;
const archiveId = gas.getYearDatabase(2019).getId();
spreadsheetApp.openById = function (id) {
  if (id === archiveId) throw new Error('mock inaccessible spreadsheet');
  return openById.call(this, id);
};
for (const action of ['listForms', 'listBudgetItems', 'getFinancialSummary']) {
  assert.equal(request(action, { year: 2019 }).error?.code, 'YEAR_DATABASE_UNAVAILABLE', action);
}
spreadsheetApp.openById = openById;

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, timezoneId: 'Asia/Taipei' });
  await page.clock.setFixedTime(new Date('2026-11-26T04:00:00Z'));
  const delayed = Promise.withResolvers();
  const firstOldRequest = Promise.withResolvers();
  const errors = [];
  const writeActions = [];
  page.on('pageerror', error => errors.push(error.message));
  let delayOldList = true;
  let failSummary = true;
  let failHistoricalLookup = false;
  await page.route('**/api/backend', async route => {
    const { action, payload } = route.request().postDataJSON();
    if (/^(save|archive)/.test(action)) writeActions.push(action);
    if (action === 'listForms' && payload.year === 2019 && delayOldList) {
      firstOldRequest.resolve();
      await delayed.promise;
    }
    const lookupFailed = action === 'listForms' && payload.includePreviousYears && failHistoricalLookup;
    const response = (action === 'getFinancialSummary' && failSummary) || lookupFailed
      ? { ok: false, error: { code: 'NETWORK_FAILURE' } }
      : request(action, payload);
    await route.fulfill({ status: response.ok ? 200 : 502, json: response });
  });

  await page.goto(server.resolvedUrls.local[0]);
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const nav = page.getByRole('navigation', { name: '主要導覽' });
  const visibleText = name => page.getByText(name, { exact: true }).filter({ visible: true });
  await button('表單紀錄', nav).click();
  const year = page.getByLabel('年度', { exact: true });
  await expect(year.locator('option')).toHaveText(['2026 年', '2019 年']);
  await expect(visibleText('本年簽呈')).toBeVisible();
  await year.selectOption('2019');
  await firstOldRequest.promise;
  await year.selectOption('2026');
  await expect(visibleText('本年簽呈')).toBeVisible();
  const lateResponse = page.waitForResponse(response => {
    const body = response.request().postDataJSON();
    return body?.action === 'listForms' && body.payload.year === 2019;
  });
  delayOldList = false;
  delayed.resolve();
  await (await lateResponse).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(visibleText('本年簽呈')).toBeVisible();
  await expect(visibleText('往年簽呈 22')).toHaveCount(0);

  await year.selectOption('2019');
  await page.getByLabel('類型', { exact: true }).selectOption('seal_approval');
  const search = page.getByLabel('搜尋表單紀錄', { exact: true });
  await search.fill('測試公司');
  await button('進階篩選').click();
  await page.getByLabel('歸檔狀態', { exact: true }).selectOption('not_archived');
  await button('下一頁').click();
  const pageNumber = page.getByText('第 2 / 2 頁');
  await expect(pageNumber).toBeVisible();
  await button('開啟編輯').filter({ visible: true }).first().click();
  await expect(button('用印／簽呈', nav)).toHaveAttribute('aria-current', 'page');
  await button('表單紀錄', nav).click();
  await expect(year).toHaveValue('2019');
  await expect(page.getByLabel('類型', { exact: true })).toHaveValue('seal_approval');
  await expect(search).toHaveValue('測試公司');
  await expect(page.getByLabel('歸檔狀態', { exact: true })).toHaveValue('not_archived');
  await expect(pageNumber).toBeVisible();

  await button('開啟舊表單').click();
  const dialog = page.getByRole('dialog', { name: '開啟舊表單' });
  await expect(dialog.getByLabel('年度').locator('option')).toHaveText(['2026 年', '2019 年']);
  await page.keyboard.press('Escape');

  await button('主檔管理', nav).click();
  await button('預算項目', nav).click();
  await expect(year.locator('option')).toHaveText(['2026 年', '2019 年']);
  await year.selectOption('2019');
  const budgetRow = page.getByRole('row').filter({ hasText: budget.budgetItemId });
  await expect(budgetRow).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('暫時無法取得累計請款與剩餘預算');
  await expect(budgetRow.getByRole('cell', { name: '—', exact: true })).toHaveCount(2);
  await expect(budgetRow).not.toContainText('11,000');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(visibleText('—')).toHaveCount(2);
  await expect(page.getByRole('alert')).toContainText('暫時無法取得累計請款與剩餘預算');
  await page.setViewportSize({ width: 1200, height: 900 });
  failSummary = false;
  await button('重試財務彙總').click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(budgetRow.getByRole('cell', { name: '0', exact: true })).toBeVisible();
  await expect(budgetRow.getByRole('cell', { name: '11,000', exact: true })).toBeVisible();
  await expect(budgetRow.getByRole('cell', { name: '—', exact: true })).toHaveCount(0);
  await expect(year).toHaveValue('2019');

  await button('請款摘要', budgetRow).click();
  const claims = page.getByRole('dialog', { name: '請款摘要' });
  await expect(claims.getByText('2019 年度 · 歷年預算', { exact: true })).toBeVisible();
  await expect(claims.getByText('0 期', { exact: true })).toBeVisible();
  await expect(claims.getByText('NT$ 11,000', { exact: true })).toBeVisible();
  await expect(claims.getByText('NT$ 0', { exact: true })).toHaveCount(2);
  await button('關閉請款摘要', claims).click();
  await expect(button('請款摘要', budgetRow)).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('請款摘要').click();
  await expect(claims.getByText('NT$ 11,000', { exact: true })).toBeVisible();
  await expect(claims).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1200, height: 900 });

  await button('編輯', budgetRow).click();
  await page.locator('form select').filter({ has: page.getByRole('option', { name: '-- 未指定廠商 --' }) }).selectOption('');
  await button('儲存').click();
  await expect(budgetRow).toContainText('未指定');
  const reloaded = request('listBudgetItems', { year: 2019 }).data.find(item => item.budgetItemId === budget.budgetItemId);
  assert.equal(reloaded.vendorId, '');
  assert.equal(reloaded.vendorName, '');

  gas.handleSaveBudgetItem({ ...reloaded, status: 'closed' });
  gas.handleSaveSubProject({ ...subProject, status: 'closed' });
  gas.handleSaveProject({ ...project, status: 'closed' });

  const originalClaim = {
    formType: 'payment_request', historicalPayment: true, year: 2026,
    company: project.company, projectId: project.projectId, subProjectId: subProject.subProjectId,
    vendorName: vendor.vendorName, budgetType: 'unbudgeted', amount: 250,
  };
  const currentYear = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Taipei' }).format(new Date());
  for (const applyDate of [`${currentYear}-01-01`, '2016-02-30', '']) {
    const result = request('saveForm', { ...originalClaim, payloadJson: { applyDate } });
    assert.equal(result.error?.code, 'VALIDATION_ERROR', applyDate);
  }
  assert.equal(gas.getYearDatabase(2016), null);
  const unbudgeted = request('saveForm', { ...originalClaim, payloadJson: { applyDate: '2016-02-29' } });
  assert.equal(unbudgeted.ok, true, unbudgeted.error?.message);
  assert.match(unbudgeted.data.formId, /^FRM-2016-/);
  assert.equal(unbudgeted.data.claimPeriodKey, '2016-03');
  assert.ok(request('listDatabaseYears').data.includes(2016));
  const normal = request('saveForm', { ...originalClaim, historicalPayment: false, payloadJson: { applyDate: '2019-06-12' } });
  assert.equal(normal.error?.code, 'VALIDATION_ERROR');

  const writesBeforeBackfill = writeActions.length;
  await button('請款管理', nav).click();
  await button('補登舊年度請款', nav).click();
  await expect(button('補登舊年度請款', nav)).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: '補登舊年度請款' })).toBeVisible();
  const date = page.getByLabel('原始申請日期');
  await expect(date).toHaveValue('');
  await expect(date).toHaveAttribute('max', '2025-12-31');
  const requisition = page.getByPlaceholder('請購單號');
  await expect(requisition).toBeHidden();
  await expect(page.getByRole('heading', { name: '付款方式' })).toBeHidden();
  await button('顯示補充欄位').click();
  await expect(page.getByRole('heading', { name: '付款方式' })).toBeVisible();
  await requisition.fill('OLD-2019');
  await button('收合補充欄位').click();
  await expect(requisition).toBeHidden();
  await date.fill('2026-01-01');
  await button('儲存補登').click();
  await expect(page.getByRole('alert')).toContainText('請填寫本年度以前的原始申請日期');
  await date.fill('2019-06-12');

  const selectByOption = value => page.locator('select')
    .filter({ has: page.locator(`option[value="${value}"]`) }).selectOption(value);
  await selectByOption('custom');
  await page.getByPlaceholder('請輸入公司完整名稱').fill(project.company);
  await selectByOption(project.projectId);
  await selectByOption(subProject.subProjectId);
  await selectByOption(budget.budgetItemId);
  await selectByOption(vendor.vendorId);
  const installment = page.getByLabel('請款期次', { exact: true });
  await expect(installment).toHaveValue('');
  await installment.fill('第 2 期');
  await page.getByPlaceholder('0', { exact: true }).first().fill('500');
  await button('儲存補登').click();
  await expect(button('表單紀錄', nav)).toHaveAttribute('aria-current', 'page');
  await expect(year).toHaveValue('2019');
  await expect(page.getByLabel('類型', { exact: true })).toHaveValue('payment_request');
  const historicalRecords = request('listForms', { year: 2019, formType: 'payment_request' }).data;
  assert.equal(historicalRecords.length, 1);
  const [claim] = historicalRecords;
  const newRow = page.getByRole('row').filter({ hasText: claim.formId });
  await expect(newRow).toBeFocused();
  await expect(newRow).toContainText('剛補登');
  await expect(newRow).toContainText('2019-06-12');
  await expect(newRow).toContainText(claim.periodName);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(visibleText('剛補登')).toBeVisible();
  await expect(visibleText('2019-06-12')).toBeVisible();
  await expect(page.getByText(`請款期別 ${claim.periodName}`, { exact: true }).filter({ visible: true })).toBeVisible();
  assert.match(claim.formId, /^FRM-2019-/);
  assert.equal(claim.budgetItemId, budget.budgetItemId);
  assert.equal(claim.amount, 500);
  assert.equal(claim.status, 'submitted');
  assert.equal(claim.claimPeriodKey, '2019-06');
  const snapshot = JSON.parse(claim.payloadJson);
  assert.equal(snapshot.installment, '第 2 期');
  assert.equal(snapshot.requisitionNumber, 'OLD-2019');
  assert.equal(request('getFinancialSummary').data.budgetItems[budget.budgetItemId].claimedAmount, 500);
  assert.deepEqual(writeActions.slice(writesBeforeBackfill), ['saveForm']);

  await button('請款管理', nav).click();
  await button('補登舊年度請款', nav).click();
  await date.fill('2019-06-12');
  await selectByOption('custom');
  await page.getByPlaceholder('請輸入公司完整名稱').fill(project.company);
  await selectByOption(project.projectId);
  await selectByOption(subProject.subProjectId);
  await selectByOption(budget.budgetItemId);
  await selectByOption(vendor.vendorId);
  await page.getByPlaceholder('0', { exact: true }).first().fill('100');
  const dateCheck = page.locator('#payment-date-check');
  const installmentCheck = page.locator('#payment-installment-check');
  const saveBackfill = button('儲存補登');
  await expect(installment).toHaveValue('');
  await expect(dateCheck).toContainText('相同申請日期已有 1 筆請款');
  await expect(dateCheck).toContainText(claim.formId);
  await expect(installmentCheck).not.toContainText('相同期次');
  await expect(saveBackfill).toBeDisabled();
  await date.fill('2019-06-13');
  await expect(dateCheck).not.toContainText('相同申請日期');
  await installment.fill('第 ２ 期');
  await expect(installmentCheck).toContainText('相同期次已有 1 筆請款');
  await expect(installmentCheck).toContainText(claim.formId);
  await expect(installmentCheck).toContainText('2019-06-12');
  await expect(saveBackfill).toBeDisabled();
  assert.deepEqual(writeActions.slice(writesBeforeBackfill), ['saveForm']);
  await date.fill('2019-06-12');
  await expect(dateCheck).toContainText(claim.formId);
  await expect(installmentCheck).toContainText(claim.formId);
  await expect(saveBackfill).toBeDisabled();
  assert.deepEqual(writeActions.slice(writesBeforeBackfill), ['saveForm']);

  await installment.fill('第 3 期');
  await date.fill('2019-06-13');
  await expect(saveBackfill).toBeEnabled();
  failHistoricalLookup = true;
  await saveBackfill.click();
  await expect(page.getByRole('alert')).toContainText('暫時無法核對請款資料');
  assert.deepEqual(writeActions.slice(writesBeforeBackfill), ['saveForm']);

  failHistoricalLookup = false;
  await saveBackfill.click();
  await expect(button('表單紀錄', nav)).toHaveAttribute('aria-current', 'page');
  assert.deepEqual(writeActions.slice(writesBeforeBackfill), ['saveForm', 'saveForm']);
  assert.equal(request('listForms', { year: 2019, formType: 'payment_request' }).data.length, 2);

  await button('請款管理', nav).click();
  await button('補登舊年度請款', nav).click();
  await date.fill('2016-02-29');
  await selectByOption('custom');
  await page.getByPlaceholder('請輸入公司完整名稱').fill(project.company);
  await selectByOption(project.projectId);
  await selectByOption(subProject.subProjectId);
  await page.getByRole('radio', { name: /^無預算/ }).check();
  await selectByOption(vendor.vendorId);
  await expect(dateCheck).toContainText(unbudgeted.data.formId);
  await expect(saveBackfill).toBeDisabled();
  assert.equal(request('listForms', { year: 2016, formType: 'payment_request' }).data.length, 1);

  assert.deepEqual(errors, []);
  console.log('PASS database UI: registered years, stale query protection, retained filters/page, summary retry and persisted vendor clearing');
  console.log('PASS historical claims: valid original date, new year creation, closed budget, records navigation and financial summary');
  console.log('PASS historical duplicate blocking: date-only, installment-only, both, no-budget claims, and lookup retry');
} finally {
  await browser?.close();
  await server.close();
}
