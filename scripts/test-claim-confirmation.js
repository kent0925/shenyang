/**
 * 前期請款結果確認：次月打開請款單、計算前期累計前跳出勾選，並需兩次確認才寫入。
 */
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const company = '昇陽開發實業股份有限公司';
const project = { company, projectId: 'PRJ-1', projectName: '測試工程', status: 'active' };
const subProject = { projectId: project.projectId, subProjectId: 'SUB-1', subProjectName: '測試分案', status: 'active' };
const budget = { ...project, ...subProject, budgetItemId: 'BUD-2026-000002', itemName: '鑽探工程', status: 'active', budgetAmount: 1000000, terminatedAmount: 0 };
const vendor = { vendorId: 'VEN-1', vendorName: '測試工程行', isActive: true };

function payment(formId, installment, applyDate, amount, overrides = {}) {
  return {
    ...project, ...subProject, ...vendor, formId, formType: 'payment_request', status: 'submitted',
    createdAt: applyDate, updatedAt: applyDate, version: 1, budgetType: 'budgeted',
    budgetItemId: budget.budgetItemId, amount, ...overrides,
    payloadJson: JSON.stringify({
      ...project, ...subProject, vendorId: vendor.vendorId, vendor: vendor.vendorName,
      project: project.projectName, budgetItemId: budget.budgetItemId,
      installment, applyDate, currentAmount: String(amount),
    }),
  };
}

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  let forms = [];
  let statusRequests = [];
  let failStatus = false;

  const newPage = async () => {
    const page = await browser.newPage({ timezoneId: 'Asia/Taipei' });
    await page.clock.setFixedTime(new Date('2026-12-05T04:00:00Z'));
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.route('**/api/backend', async route => {
      const { action, payload } = route.request().postDataJSON();
      if (action === 'setFormStatuses') {
        statusRequests.push(payload);
        if (failStatus) return route.fulfill({ status: 500, json: { ok: false, error: { code: 'INTERNAL_ERROR', message: '寫入失敗' } } });
        for (const item of payload.items) {
          forms = forms.map(form => form.formId === item.formId ? { ...form, status: item.status } : form);
        }
        return route.fulfill({ json: { ok: true, data: payload.items } });
      }
      const data = {
        listForms: forms.filter(form => !payload.projectId || form.projectId === payload.projectId),
        listProjects: [project],
        listSubProjects: [subProject],
        listBudgetItems: [budget],
        listVendors: [vendor],
      };
      await route.fulfill({ json: { ok: true, data: data[action] ?? [] } });
    });
    await page.goto(server.resolvedUrls.local[0]);
    return page;
  };
  const openPaymentTab = page => page.getByRole('button', { name: '請款單', exact: true }).click();
  const dialogOf = page => page.getByRole('dialog', { name: '確認前期請款結果' });

  // 1. 次月打開請款單：只列近 3 個月內、仍為已送出的請款
  forms = [
    payment('FRM-2026-000001', '1', '2026-10-10', 1000),
    payment('FRM-2026-000002', '2', '2026-11-10', 2000),
    payment('FRM-2026-000003', '1', '2026-11-12', 300, { status: 'approved' }),
    payment('FRM-2026-000004', '3', '2026-12-01', 400),
    payment('FRM-2026-000005', '1', '2026-08-10', 500),
  ];
  let page = await newPage();
  await openPaymentTab(page);
  let dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('checkbox')).toHaveCount(3); // 全選 + 兩筆
  await expect(dialog).toContainText('FRM-2026-000001');
  await expect(dialog).toContainText('FRM-2026-000002');
  await expect(dialog).not.toContainText('FRM-2026-000004'); // 本月
  await expect(dialog).not.toContainText('FRM-2026-000005'); // 超過 3 個月
  await dialog.getByRole('button', { name: '稍後再確認' }).click();
  await expect(dialog).toHaveCount(0);
  assert.equal(statusRequests.length, 0);
  // 同一次開啟網頁不再重複詢問
  await page.getByRole('button', { name: '用印／簽呈', exact: true }).click();
  await openPaymentTab(page);
  await page.waitForTimeout(300);
  await expect(dialogOf(page)).toHaveCount(0);
  console.log('PASS monthly prompt lists last 3 months of unconfirmed claims; later defers for the session');
  await page.close();

  // 2. 勾選 → 下一步 → 再次確認 → 寫入；失敗可重試
  page = await newPage();
  await openPaymentTab(page);
  dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('checkbox', { name: /FRM-2026-000002/ }).uncheck();
  await dialog.getByRole('button', { name: '下一步' }).click();
  const review = page.getByRole('dialog', { name: '再次確認' });
  await expect(review).toContainText('請款成功 1 筆，共 1,000 元');
  await expect(review).toContainText('退回 1 筆，共 2,000 元');
  await review.getByRole('button', { name: '返回修改' }).click();
  await expect(dialog.getByRole('checkbox', { name: /FRM-2026-000002/ })).not.toBeChecked();
  await dialog.getByRole('button', { name: '下一步' }).click();
  failStatus = true;
  await review.getByRole('button', { name: '確定送出' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  failStatus = false;
  await review.getByRole('button', { name: '確定送出' }).click();
  await expect(review).toHaveCount(0);
  assert.deepEqual(statusRequests.at(-1), { items: [
    { formId: 'FRM-2026-000001', status: 'approved' },
    { formId: 'FRM-2026-000002', status: 'rejected' },
  ] });
  await expect(page.getByText('已確認前期請款：成功 1 筆、退回 1 筆')).toBeVisible();
  console.log('PASS two-step confirmation writes approved/rejected and retries after failure');
  await page.close();

  // 3. 計算前期累計前：同範圍內未確認的請款（即使超過 3 個月）要先確認，退回者不計入期次
  statusRequests = [];
  forms = [payment('FRM-2026-000005', '1', '2026-08-10', 500)];
  page = await newPage();
  await openPaymentTab(page);
  await page.waitForTimeout(300);
  await expect(dialogOf(page)).toHaveCount(0); // 8 月超出開啟提示範圍
  const selectByOption = value => page.locator('select')
    .filter({ has: page.locator('option[value="' + value + '"]') }).selectOption(value);
  await selectByOption(project.projectId);
  await selectByOption(subProject.subProjectId);
  await selectByOption(budget.budgetItemId);
  await selectByOption(vendor.vendorId);
  await page.getByPlaceholder('0', { exact: true }).first().fill('100');
  await page.getByRole('button', { name: '預覽', exact: true }).click();
  dialog = dialogOf(page);
  await expect(dialog).toContainText('計算本期的期次與前期累計前');
  await expect(dialog).toContainText('FRM-2026-000005');
  await dialog.getByRole('checkbox', { name: /FRM-2026-000005/ }).uncheck();
  await dialog.getByRole('button', { name: '下一步' }).click();
  await page.getByRole('dialog', { name: '再次確認' }).getByRole('button', { name: '確定送出' }).click();
  await expect(page.locator('#modal-payment-view')).toBeVisible();
  assert.deepEqual(statusRequests.at(-1), { items: [{ formId: 'FRM-2026-000005', status: 'rejected' }] });
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();
  await expect(page.getByLabel('請款期次', { exact: true })).toHaveValue('1');
  console.log('PASS scope prompt before cumulative: rejected claim excluded from installment');

  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
