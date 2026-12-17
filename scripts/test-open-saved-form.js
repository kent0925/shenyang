import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const seal = {
  formId: 'FRM-2026-000001',
  formType: 'seal_approval',
  company: '昇陽開發實業股份有限公司',
  updatedAt: '2026-11-01',
  version: 1,
  payloadJson: JSON.stringify({ applyDate: '2026-11-01', subject: '本年簽呈', types: ['簽呈'] }),
};
const olderSeal = {
  ...seal,
  formId: 'FRM-2025-000002',
  updatedAt: '2025-11-01',
  payloadJson: JSON.stringify({ applyDate: '2025-11-01', subject: '往年簽呈', types: ['簽呈'] }),
};
const payment = {
  ...seal,
  formId: 'FRM-2025-000003',
  formType: 'payment_request',
  projectName: '手動輸入專案',
  vendorName: '舊廠商',
  payloadJson: JSON.stringify({ applyDate: '2025-11-01', vendor: '舊廠商', project: '手動輸入專案' }),
};
const records = { 2026: [seal], 2025: [olderSeal, payment] };

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 320, height: 640 }, timezoneId: 'Asia/Taipei' });
  await page.clock.setFixedTime(new Date('2026-11-26T04:00:00Z'));
  const errors = [];
  const details = [];
  page.on('pageerror', error => errors.push(error.message));

  let holdDetails;
  let failList = false;
  await page.route('**/api/backend', async route => {
    const { action, payload } = route.request().postDataJSON();
    const yearRecords = records[payload.year] ?? [];
    let data = [];
    if (action === 'listForms') {
      if (failList) {
        return route.fulfill({ status: 503, json: { ok: false, error: { code: 'NETWORK_FAILURE' } } });
      }
      data = yearRecords.filter(record => !payload.formType || payload.formType === record.formType);
    }
    if (action === 'getForm') {
      details.push(payload);
      if (holdDetails) await holdDetails.promise;
      data = yearRecords.find(record => record.formId === payload.formId);
    }
    return route.fulfill({ json: { ok: true, data } });
  });

  await page.goto(server.resolvedUrls.local[0]);
  const nav = page.getByRole('navigation', { name: '主要導覽' });
  const shortcut = page.getByRole('button', { name: '開啟舊表單', exact: true });
  const dialog = page.getByRole('dialog', { name: '開啟舊表單' });
  const search = dialog.getByRole('searchbox');
  const types = dialog.getByLabel('表單類型');
  const years = dialog.getByLabel('年度');
  const recent = dialog.getByRole('region', { name: '最近開啟' });
  const subject = page.getByPlaceholder('例如：紅淡山鑽探工程報價、辦公室租賃合約續約');

  await subject.fill('尚未存檔的修改');
  await shortcut.click();
  await expect(search).toBeFocused();
  await expect(types).toHaveValue('seal_approval');
  const bounds = await dialog.boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.height <= 640);
  await search.fill('往年簽呈');
  await years.selectOption('2025');
  const olderSealResult = dialog.getByRole('button', { name: /往年簽呈/ });
  await expect(olderSealResult).toBeVisible();
  const firstPrompt = page.waitForEvent('dialog');
  const firstClick = olderSealResult.click();
  const cancelPrompt = await firstPrompt;
  assert.match(cancelPrompt.message(), /未儲存的表單內容/);
  await cancelPrompt.dismiss();
  await firstClick;
  await expect(olderSealResult).toBeEnabled();
  await expect(subject).toHaveValue('尚未存檔的修改');
  await expect(dialog).toBeVisible();
  const secondPrompt = page.waitForEvent('dialog');
  const secondClick = olderSealResult.click();
  await (await secondPrompt).accept();
  await secondClick;
  await expect(dialog).toHaveCount(0);
  await expect(subject).toHaveValue('往年簽呈');
  await expect(shortcut).toBeFocused();
  assert.deepEqual(details.at(-1), { formId: olderSeal.formId, year: 2025 });

  await nav.getByRole('button', { name: '請款單', exact: true }).click();
  await shortcut.click();
  await expect(types).toHaveValue('payment_request');
  await expect(recent).toHaveCount(0);
  await search.fill(payment.formId.toLowerCase());
  await expect(years).toHaveValue('2025');
  await expect(dialog.getByRole('button', { name: /舊廠商/ })).toBeVisible();
  const pending = Promise.withResolvers();
  holdDetails = pending;
  const requestedDetails = page.waitForRequest(request => request.postDataJSON()?.action === 'getForm');
  await dialog.getByRole('button', { name: /舊廠商/ }).click();
  await requestedDetails;
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const receivedDetails = page.waitForResponse(response => response.request().postDataJSON()?.action === 'getForm');
  pending.resolve();
  await receivedDetails;
  holdDetails = undefined;
  const manualProject = page.getByPlaceholder('請輸入自訂專案名稱');
  await expect(manualProject).toHaveCount(0);

  await nav.getByRole('button', { name: '表單紀錄', exact: true }).click();
  await expect(page.getByRole('button', { name: '開啟編輯', exact: true }).filter({ visible: true })).toBeVisible();
  failList = true;
  await shortcut.click();
  await expect(types).toHaveValue('all');
  await expect(recent.getByRole('button', { name: /往年簽呈/ })).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText('無法連線');
  failList = false;
  await dialog.getByRole('button', { name: '重新載入' }).click();
  await expect(dialog.getByRole('button', { name: /本年簽呈/ })).toBeVisible();
  await years.selectOption('2025');
  await search.fill('舊廠商');
  await dialog.getByRole('button', { name: /舊廠商/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(nav.getByRole('button', { name: '請款單', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(manualProject).toHaveValue('手動輸入專案');

  await page.reload();
  await shortcut.click();
  await types.selectOption('all');
  await expect(recent.getByRole('button')).toHaveCount(2);
  await expect(recent.getByRole('button').first()).toContainText('舊廠商');
  await recent.getByRole('button', { name: /往年簽呈/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(subject).toHaveValue('往年簽呈');
  assert.deepEqual(details.at(-1), { formId: olderSeal.formId, year: 2025 });
  assert.deepEqual(errors, []);
  console.log('PASS open saved form: mobile entry, type/year search, draft protection, cancel, retry, hydration and persistent recents');
} finally {
  await browser?.close();
  await server.close();
}
