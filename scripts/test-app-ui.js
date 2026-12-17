import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const company = '昇陽開發實業股份有限公司';
const project = { company, projectId: 'PRJ-1', projectName: '測試專案', status: 'active' };
const subproject = { ...project, subProjectId: 'SUB-1', subProjectName: '測試分案' };
const vendor = { vendorId: 'VEN-1', vendorName: '測試廠商', isActive: true };
const budget = { ...subproject, ...vendor, budgetItemId: 'BUD-1', itemName: '測試預算', budgetAmount: 1000, year: 2026 };
const form = {
  ...subproject, ...vendor, formId: 'FRM-2026-000001', formType: 'payment_request', status: 'submitted',
  updatedAt: '2026-11-25', amount: 100, version: 1, excelFileId: 'test-xlsx', pdfFileId: 'test-pdf',
};
const sealRecord = { ...form, formId: 'FRM-2026-000003', formType: 'seal_approval', vendorId: '', vendorName: '', payloadJson: JSON.stringify({ subject: '既有簽呈主旨' }) };
const period = {
  billingPeriodId: 'PER-2026-11', periodName: '2026 年 11 月', claimPeriodKey: '2026-11',
  periodStart: '2026-10-26', periodEnd: '2026-11-25', submissionDate: '2026-11-25', expectedPaymentDate: '2026-12-15',
};
const subtotals = { projectSubtotals: [], subProjectSubtotals: [], vendorSubtotals: [], budgetItemSubtotals: [] };
const totals = { totalAmount: 100, claimCount: 1, paidAmount: 0, unpaidAmount: 100 };

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: 'Asia/Taipei' });
  await page.clock.setFixedTime(new Date('2026-11-25T04:00:00Z'));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let archiveAttempts = 0;
  let saveAttempts = 0;

  await page.route('**/api/backend', async route => {
    const { action, payload } = route.request().postDataJSON();
    if (action === 'saveForm') saveAttempts++;
    if (action === 'archiveFormFiles' && ++archiveAttempts === 1) {
      return route.fulfill({ status: 503, json: { ok: false, error: { code: 'NETWORK_FAILURE' } } });
    }
    const responses = {
      listForms: [form, sealRecord],
      listProjects: [project],
      listSubProjects: [subproject],
      listVendors: [vendor],
      listBudgetItems: [budget],
      getFinancialSummary: { projects: {}, subProjects: {}, budgetItems: {}, orphanBudgetItemIds: [] },
      listBillingPeriods: [period],
      getBillingPeriodReport: { ...subtotals, ...totals, period, rows: [form] },
      getAnnualBillingReport: { ...subtotals, ...totals, year: payload.year, statusBreakdown: {}, monthlySummaries: [], projectHierarchy: [] },
      saveForm: { ...payload, formId: 'FRM-2026-000002', version: 1 },
    };
    await route.fulfill({ json: { ok: true, data: responses[action] ?? [] } });
  });

  await page.goto(server.resolvedUrls.local[0]);
  const nav = page.getByRole('navigation', { name: '主要導覽' });
  const button = (name, scope = page) => scope.getByRole('button', { name, exact: true });
  const newForm = button('開新表單');
  const newFormDialog = page.getByRole('dialog', { name: '開新表單' });
  const primaryTabs = ['用印／簽呈', '請款單', '請款管理', '表單紀錄', '主檔管理'];
  for (const label of primaryTabs) {
    const bounds = await button(label, nav).boundingBox();
    assert.ok(bounds?.width > 45 && bounds.x >= 0 && bounds.x + bounds.width <= 390, label);
  }

  const sealType = button('簽呈');
  await sealType.click();
  await expect(sealType).toHaveAttribute('aria-pressed', 'true');
  await page.getByPlaceholder('例如：紅淡山鑽探工程報價、辦公室租賃合約續約').fill('全站測試');
  const textarea = page.locator('main textarea');
  await textarea.fill(Array.from({ length: 18 }, (_, index) => '說明 ' + index).join('\n'));
  await expect(page.getByText('直接下載 PDF 會輸出單頁 A4', { exact: false })).toBeVisible();
  await textarea.fill('說明');
  await button('預覽').click();
  const dialog = page.getByRole('dialog', { name: '用印／簽呈預覽' });
  await expect(dialog).toBeVisible();
  await expect(button('列印／另存 PDF', dialog)).toBeVisible();
  await expect(button('下載 XLSM', dialog)).toBeVisible();
  await expect(button('下載 PDF', dialog)).toBeVisible();
  await expect(dialog.locator('h2').first()).toBeFocused();
  const printed = await page.pdf({ preferCSSPageSize: true, printBackground: true });
  assert.equal(printed.toString('latin1').match(/\/Type \/Page\b/g)?.length, 1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button('預覽')).toBeFocused();

  await button('存檔並歸檔').click();
  await expect(page.locator('footer').getByRole('alert')).toContainText('表單已儲存，檔案歸檔未完成');
  assert.equal(saveAttempts, 1);
  await button('存檔並歸檔').click();
  await expect(page.getByText('表單已儲存，Excel 與 PDF 已歸檔並開始下載。', { exact: true })).toBeVisible();
  assert.equal(saveAttempts, 1);
  assert.equal(archiveAttempts, 2);
  await expect(page.getByRole('heading', { name: '待歸檔附件' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '已歸檔附件' })).toBeVisible();

  await button('＋ 施工照片紀錄').click();
  const photoDialog = page.getByRole('dialog', { name: '施工照片紀錄' });
  const photoBase64 = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 120;
    canvas.height = 80;
    const context = canvas.getContext('2d');
    context.fillStyle = '#527186';
    context.fillRect(0, 0, 120, 80);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await photoDialog.getByLabel('匯入照片').setInputFiles({ name: '測試照片.png', mimeType: 'image/png', buffer: Buffer.from(photoBase64, 'base64') });
  await expect(photoDialog.getByText('照片 01', { exact: false })).toBeVisible();
  await button('預覽', photoDialog).click();
  await expect(photoDialog.getByRole('heading', { name: 'PDF 預覽 · 1 頁' })).toBeFocused();
  await button('加入附件', photoDialog).click();
  await expect(photoDialog).toHaveCount(0);
  await expect(page.getByText('施工照片紀錄 · 1 張照片', { exact: false })).toBeVisible();

  await button('表單紀錄', nav).click();
  await expect(newForm).toBeVisible();
  await expect(button('開啟舊表單')).toBeVisible();
  await expect(page.getByText('表單已儲存，Excel 與 PDF 已歸檔並開始下載。', { exact: true })).toHaveCount(0);
  await expect(page.getByText('既有簽呈主旨', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.getByRole('button', { name: '進階篩選', exact: true }).click();
  await page.getByLabel('受款廠商', { exact: true }).selectOption(vendor.vendorId);
  await expect(page.getByText('2026 年 · 測試廠商')).toBeVisible();
  await expect(button('開啟編輯')).toBeVisible();
  await expect(button('歷史版本')).toBeVisible();
  await expect(page.getByRole('group', { name: '現行歸檔檔案' })).toBeVisible();

  await button('請款管理', nav).click();
  await expect(newForm).toBeVisible();
  await button('請款總表', nav).click();
  const reportNav = page.getByRole('group', { name: '請款報表' });
  await expect(button('請款母表', reportNav)).toHaveAttribute('aria-pressed', 'true');
  await button('每月報表', reportNav).click();
  await expect(page.getByLabel('報表期別')).toHaveValue(period.billingPeriodId);
  await expect(page.getByText('報表期別與區間：')).toBeVisible();
  await expect(page.getByText('本期請款總額')).toBeVisible();
  await expect(page.getByText('已付款案件請款額', { exact: true })).toBeVisible();
  await button('年度報表', reportNav).click();
  await expect(page.getByText('資料來源為系統請款紀錄，依所選年度與月份區間統計。')).toBeVisible();
  await expect(page.getByText('統計期間為 2026 年第 1 至 12 月請款期別。', { exact: false })).toBeVisible();
  await button('請款母表', reportNav).click();
  await expect(page.getByRole('heading', { name: '每月及年度請款總表（母表）', exact: false })).toBeVisible();

  await button('主檔管理', nav).click();
  await expect(newForm).toBeVisible();
  await newForm.click();
  await expect(newFormDialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(newFormDialog).toHaveCount(0);
  await expect(newForm).toBeFocused();
  for (const label of ['專案主檔', '分案主檔', '預算項目', '廠商主檔']) {
    await button(label, nav).click();
    const search = page.getByRole('searchbox', { name: '搜尋' + label });
    await expect(search).toBeVisible();
    await search.fill('查無此項');
    await button('清除搜尋').click();
    await expect(search).toHaveValue('');
  }
  await button('分案主檔', nav).click();
  await button('編輯分案').click();
  const subprojectDialog = page.getByRole('dialog', { name: '編輯分案' });
  await expect(subprojectDialog.getByLabel('所屬主專案')).toBeDisabled();
  await button('取消', subprojectDialog).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByRole('columnheader', { name: '分案總預算' })).toBeVisible();

  await newForm.click();
  await button('請款單', newFormDialog).click();
  await expect(newFormDialog).toHaveCount(0);
  await expect(button('請款單', nav)).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('footer')).toContainText('全新請款單');

  await button('表單紀錄', nav).click();
  await newForm.click();
  const prompt = page.waitForEvent('dialog');
  const selectSeal = button('用印／簽呈', newFormDialog).click();
  const resetPrompt = await prompt;
  assert.match(resetPrompt.message(), /未儲存的變更將會遺失/);
  await resetPrompt.dismiss();
  await selectSeal;
  await expect(newFormDialog).toBeVisible();
  page.once('dialog', confirmation => confirmation.accept());
  await button('用印／簽呈', newFormDialog).click();
  await expect(newFormDialog).toHaveCount(0);
  await expect(button('用印／簽呈', nav)).toHaveAttribute('aria-current', 'page');
  await expect(page.getByPlaceholder('例如：紅淡山鑽探工程報價、辦公室租賃合約續約')).toHaveValue('');

  assert.deepEqual(errors, []);
  console.log('PASS app UI: mobile navigation, keyboard preview, archive retry, attachment groups, record filters, report navigation and master lists');
} finally {
  await browser?.close();
  await server.close();
}
