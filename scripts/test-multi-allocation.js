/**
 * 一張請款單合併多個分案：表單新增分案、各分案期次與累計、預覽明細表、Excel 與存檔內容。
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import JSZip from 'jszip';
import { createServer } from 'vite';

const company = '昇陽開發實業股份有限公司';
const project = { company, projectId: 'PRJ-1', projectName: '測試工程', status: 'active' };
const subA = { projectId: project.projectId, subProjectId: 'SUB-A', subProjectName: 'A棟', status: 'active' };
const subB = { projectId: project.projectId, subProjectId: 'SUB-B', subProjectName: 'B棟', status: 'active' };
const budgetA = { ...project, ...subA, budgetItemId: 'BUD-2026-000001', itemName: 'A棟結構', status: 'active', budgetAmount: 1000000, terminatedAmount: 0 };
const budgetB = { ...project, ...subB, budgetItemId: 'BUD-2026-000002', itemName: 'B棟結構', status: 'active', budgetAmount: 500000, terminatedAmount: 0 };
const vendor = { vendorId: 'VEN-1', vendorName: '測試工程行', isActive: true };

// 前期：一張已送審的合併請款單（A 第1期 100,000、B 第1期 50,000）
const previousMulti = {
  ...project, ...subA, ...vendor, formId: 'FRM-2026-000001', formType: 'payment_request', status: 'submitted',
  createdAt: '2026-11-01', updatedAt: '2026-11-01', version: 1, budgetType: 'budgeted',
  budgetItemId: budgetA.budgetItemId, amount: 150000,
  payloadJson: JSON.stringify({
    company, projectId: project.projectId, project: project.projectName, subProjectId: subA.subProjectId, subProjectName: 'A棟',
    vendorId: vendor.vendorId, vendor: vendor.vendorName, budgetType: 'budgeted', budgetItemId: budgetA.budgetItemId, budgetItemName: 'A棟結構',
    installment: '1', applyDate: '2026-11-01', currentAmount: '100000',
    extraAllocations: [{ subProjectId: subB.subProjectId, subProjectName: 'B棟', budgetItemId: budgetB.budgetItemId, budgetItemName: 'B棟結構', contractTotal: '500,000', installment: '1', currentAmount: '50000', retentionAmount: '', advanceDeduction: '', penaltyDiscount: '' }],
  }),
};

const cellValue = (xml, cell) => xml.match(new RegExp('<c r="' + cell + '"[^>]*>(.*?)</c>'))?.[1] ?? '';

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ timezoneId: 'Asia/Taipei' });
  await page.clock.setFixedTime(new Date('2026-12-10T04:00:00Z'));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());

  let lastSaved;
  await page.route('**/api/backend', async route => {
    const { action, payload } = route.request().postDataJSON();
    if (action === 'saveForm') lastSaved = payload;
    const data = {
      listForms: [previousMulti],
      listProjects: [project],
      listSubProjects: [subA, subB],
      listBudgetItems: [budgetA, budgetB].filter(item => !payload.subProjectId || item.subProjectId === payload.subProjectId),
      listVendors: [vendor],
      saveForm: { ...previousMulti, formId: 'FRM-2026-000010', version: 1 },
      archiveFormFiles: {},
    };
    await route.fulfill({ json: { ok: true, data: data[action] ?? [] } });
  });

  await page.goto(server.resolvedUrls.local[0]);
  const selectByOption = (value, nth = 0) => page.locator('select')
    .filter({ has: page.locator('option[value="' + value + '"]') }).nth(nth).selectOption(value);

  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('button', { name: '請款單', exact: true }).click();
  await selectByOption(project.projectId);
  await selectByOption(subA.subProjectId);
  await selectByOption(budgetA.budgetItemId);
  await selectByOption(vendor.vendorId);
  await page.locator('#payment-current-amount').fill('200000');
  await expect(page.getByLabel('請款期次', { exact: true })).toHaveValue('2');

  // 新增第二個分案
  await page.getByRole('button', { name: '新增分案' }).click();
  const extra = page.getByLabel('分案 2');
  await extra.locator('select').first().selectOption(subB.subProjectId);
  await extra.locator('select').nth(1).selectOption(budgetB.budgetItemId);
  await extra.getByLabel('分案 2 請款額').fill('80000');
  await expect(extra.locator('input[placeholder="例如 1"]')).toHaveValue('2');
  await expect(extra.getByText('請款後預算餘額 NT$ 370,000')).toBeVisible();
  await expect(page.getByText('本期實付金額（全部分案合計）')).toBeVisible();
  await expect(page.getByText('NT$ 280,000', { exact: true })).toBeVisible();
  console.log('PASS form: extra allocation row, per-allocation installment and budget remaining');

  // 超出 B 預算 → 不可存檔
  await extra.getByLabel('分案 2 請款額').fill('460000');
  await expect(extra.getByText('超出預算 NT$ 10,000')).toBeVisible();
  await extra.getByLabel('分案 2 請款額').fill('80000');

  // 預覽：主表合計、明細表各分案累計
  await page.getByRole('button', { name: '預覽', exact: true }).click();
  const modal = page.locator('#modal-payment-view');
  await expect(modal.getByRole('cell', { name: '280,000', exact: true }).first()).toBeVisible();
  await expect(modal.getByRole('cell', { name: '430,000', exact: true }).first()).toBeVisible(); // 截至本期累計 150,000 + 280,000
  await expect(modal.getByRole('cell', { name: '1,500,000', exact: true })).toHaveCount(2); // 合約總額 + 預算管理的合約金額（兩個分案合計）
  await expect(modal.getByText('【分案明細】分案')).toBeVisible();
  const rowA = modal.locator('div.grid').filter({ hasText: 'A棟結構' });
  await expect(rowA).toContainText('300,000');
  const rowB = modal.locator('div.grid').filter({ hasText: 'B棟結構' });
  await expect(rowB).toContainText('130,000');
  console.log('PASS preview: totals in main table, per-allocation cumulative in detail table');

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下載 Excel', exact: true }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('text');
  assert.match(cellValue(xml, 'H13'), /<v>280000<\/v>/);
  assert.match(cellValue(xml, 'H15'), /SUM\(H13,150000\)/);
  assert.match(cellValue(xml, 'I10'), /<v>1500000<\/v>/);
  const shared = await zip.file('xl/sharedStrings.xml')?.async('text') ?? '';
  assert.ok((xml + shared).includes('【分案明細】'), 'Excel description has allocation detail header');
  assert.ok((xml + shared).includes('B棟｜B棟結構｜第 2 期'), 'Excel description has B allocation row');
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();
  console.log('PASS Excel: combined amounts, cumulative formula and allocation detail lines');

  await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
  await expect.poll(() => lastSaved?.amount, { timeout: 20000 }).toBe(280000);
  assert.equal(lastSaved.subProjectId, subA.subProjectId);
  assert.equal(lastSaved.budgetItemId, budgetA.budgetItemId);
  const savedPayload = JSON.parse(lastSaved.payloadJson);
  assert.equal(savedPayload.installment, '2');
  assert.equal(savedPayload.extraAllocations.length, 1);
  assert.equal(savedPayload.extraAllocations[0].installment, '2');
  assert.equal(savedPayload.extraAllocations[0].currentAmount, '80000');
  console.log('PASS save: total amount, main allocation fields and extraAllocations payload');

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
