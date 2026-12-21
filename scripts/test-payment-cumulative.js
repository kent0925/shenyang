import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import JSZip from 'jszip';
import { createServer } from 'vite';

const company = '昇陽開發實業股份有限公司';
const project = { company, projectId: 'PRJ-1', projectName: '測試工程', status: 'active' };
const subProject = { projectId: project.projectId, subProjectId: 'SUB-1', subProjectName: '測試分案', status: 'active' };
const budget = { ...project, ...subProject, budgetItemId: 'BUD-2026-000002', itemName: '鑽探工程', status: 'active', budgetAmount: 2222903, terminatedAmount: 1000 };
const vendor = { vendorId: 'VEN-1', vendorName: '測試工程行', isActive: true };

function payment(formId, installment, applyDate, amount, overrides = {}) {
  return {
    ...project, ...subProject, ...vendor, formId, formType: 'payment_request', status: 'approved', // 已確認成功，避免前期確認對話框介入累計測試
    createdAt: applyDate, updatedAt: applyDate, version: 1, budgetType: 'budgeted',
    budgetItemId: budget.budgetItemId, amount, ...overrides,
    payloadJson: JSON.stringify({
      ...project, ...subProject, vendorId: vendor.vendorId, vendor: vendor.vendorName,
      project: project.projectName, budgetItemId: budget.budgetItemId,
      contractTotal: '2,222,903', installment, applyDate, currentAmount: String(amount),
    }),
  };
}

const first = payment('FRM-2026-000001', '第一期', '2026-10-21', 1112685);
const second = payment('FRM-2026-000002', '第 2 期', '2026-11-20', 569310);
const forms = [
  first, second,
  payment('FRM-2026-000003', '2', '2026-11-18', 100),
  payment('FRM-2026-000004', '3', '2026-12-20', 100),
  payment('FRM-2026-000005', '1', '2026-10-20', 100, { status: 'draft' }),
  payment('FRM-2026-000006', '1', '2026-10-20', 100, { vendorId: 'VEN-2' }),
  payment('FRM-2026-000007', '1', '2026-10-20', 100, { budgetItemId: 'BUD-2026-000003' }),
];

async function verifyExcel(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('text');
  for (const [cell, formula, value] of [
    ['T13', 'H13-I13-L13-N13', 569310],
    ['H15', 'SUM(H13,1112685)', 1681995],
    ['T15', 'H15-I15-L15-N15', 1681995],
    ['H18', 'T15', 1681995],
    ['J17', 'H17-H18', 540908],
  ]) {
    const contents = xml.match(new RegExp('<c r="' + cell + '"[^>]*>(.*?)</c>'))?.[1];
    assert.equal(contents, '<f>' + formula + '</f><v>' + value + '</v>', cell);
  }
}

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ timezoneId: 'Asia/Taipei' });
  await page.clock.setFixedTime(new Date('2026-11-25T04:00:00Z'));
  const errors = [];
  const alerts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => {
    alerts.push(dialog.message());
    return dialog.accept();
  });

  let rejectHistory = false;
  let archive;
  let lastSaved;
  let returnedForms = forms;
  const historyRequests = [];
  await page.route('**/api/backend', async route => {
    const { action, payload } = route.request().postDataJSON();
    if (action === 'listForms' && payload.formType === 'payment_request') {
      historyRequests.push(payload);
      if (rejectHistory) {
        return route.fulfill({ status: 503, json: { ok: false, error: { code: 'NETWORK_FAILURE' } } });
      }
    }
    if (action === 'archiveFormFiles') archive = payload;
    if (action === 'saveForm') lastSaved = payload;
    const data = {
      listForms: returnedForms.filter(form => {
        const storageYear = Number(form.formId.split('-')[1]);
        return payload.includePreviousYears ? storageYear <= payload.year : storageYear === payload.year;
      }),
      getForm: forms.find(form => form.formId === payload.formId),
      listProjects: [project],
      listSubProjects: [subProject],
      listBudgetItems: [budget],
      listVendors: [vendor],
      saveForm: { ...second, formId: payload.formId || 'FRM-2026-000010', version: 2 },
      archiveFormFiles: {},
    };
    await route.fulfill({ json: { ok: true, data: data[action] ?? [] } });
  });

  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('button', { name: '表單紀錄', exact: true }).click();
  await page.getByRole('row').filter({ hasText: second.formId }).getByRole('button', { name: '開啟編輯' }).click();
  await expect(page.getByText('本次請款後餘額')).toBeVisible();
  const installment = page.getByLabel('請款期次', { exact: true });
  await expect(installment).toHaveValue('第 2 期');
  await expect(installment).toHaveAccessibleDescription('可直接修改期次。');
  await expect(page.getByText('已存檔期次', { exact: true })).toBeVisible();

  const paymentDetails = page.locator('div').filter({
    has: page.getByRole('heading', { name: '金額與付款明細', exact: true }),
  }).filter({ has: installment }).last();
  await expect(paymentDetails.getByText('本期實付金額', { exact: true })).toBeVisible();
  await expect(paymentDetails.getByText('NT$ 569,310', { exact: true })).toBeVisible();
  await expect(paymentDetails.getByText('點「預覽」可查看截至本期的累計請款與合約餘額。')).toBeVisible();

  const withRetention = (form, retentionAmount) => ({
    ...form, payloadJson: JSON.stringify({ ...JSON.parse(form.payloadJson), retentionAmount }),
  });
  returnedForms = [
    withRetention(payment('FRM-2026-000021', '第一期', '2026-10-01', 250000), '12,500'),
    withRetention(payment('FRM-2026-000022', '第 １ 期', '2026-10-15', 125000, { status: 'approved' }), '6,250'),
    withRetention(payment('FRM-2026-000023', '3', '2026-11-20', 75000, { status: 'paid' }), '3,750'),
    withRetention(payment('FRM-2026-000024', '', '2026-12-01', 50), '0.25'),
    payment('FRM-2026-000025', '4', '2026-12-01', 99999, { status: 'draft' }),
    payment('FRM-2026-000026', '5', '2026-12-01', 99999, { status: 'cancelled' }),
    payment('FRM-2026-000027', '6', '2026-12-01', 99999, { status: 'rejected' }),
    payment('FRM-2026-000028', '7', '2026-12-01', 99999, { budgetItemId: 'BUD-2026-000003' }),
    payment('FRM-2025-000029', '8', '2025-12-01', 99999),
  ];
  const summaryButton = page.getByRole('button', { name: '請款摘要', exact: true });
  const summary = page.getByRole('dialog', { name: '請款摘要' });
  rejectHistory = true;
  await summaryButton.click();
  await expect(summary.getByRole('alert')).toContainText('暫時無法取得請款摘要');
  rejectHistory = false;
  await summary.getByRole('button', { name: '重新載入' }).click();
  await expect(summary.locator('dt')).toHaveText(['已請期數', '累計請款', '剩餘預算', '累計保留款']);
  await expect(summary.locator('dd')).toHaveText(['2 期', 'NT$ 450,050', 'NT$ 1,771,853', 'NT$ 22,500.25']);
  await expect(summary.getByText('另有 1 張未填期次，金額已列入加總。')).toBeVisible();
  assert.deepEqual(historyRequests.at(-1), { formType: 'payment_request', year: 2026, projectId: project.projectId });
  await page.keyboard.press('Escape');
  await expect(summary).toHaveCount(0);
  await expect(summaryButton).toBeFocused();
  returnedForms = forms;
  console.log('PASS budget claim summary: grouped installments, eligible records, amounts, and retry');

  const desktopViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await paymentDetails.scrollIntoViewIfNeeded();
  assert.equal(await paymentDetails.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await expect(installment).toBeInViewport();
  await page.setViewportSize(desktopViewport);
  const initialHistoryRequests = historyRequests.length;

  const preview = page.getByRole('button', { name: '預覽', exact: true });
  const modal = page.locator('#modal-payment-view');
  rejectHistory = true;
  await preview.click();
  await expect.poll(() => alerts.length).toBe(1);
  assert.match(alerts[0], /無法讀取前期請款/);
  await expect(modal).toHaveCount(0);
  rejectHistory = false;

  await preview.click();
  await expect(modal.getByRole('cell', { name: '569,310', exact: true })).toHaveCount(2);
  await expect(modal.getByRole('cell', { name: '1,681,995', exact: true })).toHaveCount(3);
  await expect(modal.getByRole('cell', { name: '540,908', exact: true })).toHaveCount(1);
  assert.equal(historyRequests.length, initialHistoryRequests + 2);
  assert.deepEqual(historyRequests.at(-1), {
    formType: 'payment_request', year: 2026, projectId: project.projectId, includePreviousYears: true,
  });

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下載 Excel', exact: true }).click();
  await verifyExcel(await readFile(await (await download).path()));
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();

  await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
  await expect.poll(() => archive?.formId, { timeout: 20000 }).toBe(second.formId);
  await verifyExcel(Buffer.from(archive.excel.base64, 'base64'));
  const pdf = Buffer.from(archive.pdf.base64, 'base64');
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  await expect(page.locator('#hidden-payment-view').getByRole('cell', { name: '1,681,995', exact: true })).toHaveCount(3);
  await expect(installment).toHaveValue('第 2 期');
  console.log('PASS payment history: preview retry, installment matching, Excel download and Excel/PDF archive');

  returnedForms = [
    first, second,
    payment('FRM-2026-000008', '10', '2026-11-22', 100, { status: 'draft' }),
    payment('FRM-2026-000009', '11', '2026-11-22', 100, { vendorId: 'VEN-2' }),
  ];
  const selectByOption = value => page.locator('select')
    .filter({ has: page.locator('option[value="' + value + '"]') }).selectOption(value);
  const openNewPayment = async () => {
    await page.getByRole('button', { name: '開新表單', exact: true }).click();
    await expect(installment).toHaveValue('1');
    await selectByOption(project.projectId);
    await selectByOption(subProject.subProjectId);
    await selectByOption(budget.budgetItemId);
    await selectByOption(vendor.vendorId);
    await page.getByPlaceholder('0', { exact: true }).first().fill('100');
  };

  await openNewPayment();
  await expect(installment).toHaveValue('3');
  await expect(page.getByText('自動帶入', { exact: true })).toBeVisible();
  returnedForms.push(payment('FRM-2026-000011', '第三期', '2026-11-23', 100));
  await preview.click();
  await expect(modal).toBeVisible();
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();
  await expect(installment).toHaveValue('4');
  await installment.fill('8');
  await expect(installment).toHaveAccessibleDescription('預覽與存檔會使用你輸入的期次。');
  await page.getByRole('button', { name: '用印／簽呈', exact: true }).click();
  await page.getByRole('button', { name: '請款單', exact: true }).click();
  await expect(installment).toHaveValue('8');
  await preview.click();
  await expect(modal).toBeVisible();
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();
  await expect(installment).toHaveValue('8');

  await openNewPayment();
  await expect(installment).toHaveValue('4');
  returnedForms.push(payment('FRM-2026-000012', '4', '2026-11-24', 100));
  await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
  await expect.poll(() => archive?.formId, { timeout: 20000 }).toBe('FRM-2026-000010');
  assert.equal(JSON.parse(lastSaved.payloadJson).installment, '5');
  await expect(installment).toHaveValue('5');
  console.log('PASS automatic installment: next number, saved records preserved, manual override, and refresh before preview and save');

  const existing = payment('FRM-2026-000013', '1', '2026-12-10', 500, { budgetType: 'unbudgeted', budgetItemId: '' });
  const existingSnapshot = JSON.parse(existing.payloadJson);
  existing.payloadJson = JSON.stringify({ ...existingSnapshot, budgetItemId: '', contractNumber: 'C-2026' });
  returnedForms = [existing];
  await page.getByRole('button', { name: '開新表單', exact: true }).click();
  await page.locator('input[type="date"]').first().fill('2027-01-10');
  await selectByOption(project.projectId);
  await selectByOption(subProject.subProjectId);
  await selectByOption(vendor.vendorId);
  await page.locator('input[value="unbudgeted"]').check();
  await page.getByPlaceholder('合約或訂單編號').fill('C-2026');
  const amount = page.getByPlaceholder('0', { exact: true }).first();
  await amount.fill('300');
  await expect(installment).toHaveValue('2');
  await preview.click();
  await expect(modal.getByRole('cell', { name: '800', exact: true })).toHaveCount(3);
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();

  await amount.fill('0x10');
  await preview.click();
  await expect(modal.getByRole('cell', { name: '16', exact: true })).toHaveCount(2);
  await expect(modal.getByRole('cell', { name: '516', exact: true })).toHaveCount(3);
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();

  archive = undefined;
  await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
  await expect.poll(() => archive?.formId, { timeout: 20000 }).toBeTruthy();
  assert.equal(lastSaved.amount, 16);
  const archivedWorkbook = await JSZip.loadAsync(Buffer.from(archive.excel.base64, 'base64'));
  const sheet = await archivedWorkbook.file('xl/worksheets/sheet1.xml').async('text');
  assert.match(sheet, /<c r="H13"[^>]*><v>16<\/v><\/c>/);
  assert.match(sheet, /<c r="H15"[^>]*><f>SUM\(H13,500\)<\/f><v>516<\/v><\/c>/);
  assert.deepEqual(errors, []);
  console.log('PASS cross-year installment and cumulative amounts, including equal database, preview and Excel amounts');
} finally {
  await browser?.close();
  await server.close();
}
