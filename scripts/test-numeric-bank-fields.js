// 試算表以數字回傳銀行代碼／帳號時，選廠商、開舊單與廠商主檔都不可當掉
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { createServer } from 'vite';

const flat = { vendorId: 'VEN-1', vendorName: '數字帳號工程行', taxId: 12345675, entityType: '公司', isActive: true,
  bankCode: 13, bankName: '國泰世華商業銀行', branchCode: 21, branchName: '測試分行', accountName: '數字帳號工程行', accountNumber: 54035011911 };
const listed = { ...flat, vendorId: 'VEN-2', vendorName: '清單帳號工程行', bankAccounts: [{ ...flat, accountNumber: 123456789 }] };
// 帳號含「-」時試算表保留為文字，但銀行代碼仍可能是數字
const dashed = { ...flat, vendorId: 'VEN-3', vendorName: '破折號帳號工程行', accountNumber: '054-03-5011911' };

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/backend', route => route.fulfill({ json: {
    ok: true, data: route.request().postDataJSON().action === 'listVendors' ? [flat, listed, dashed] : [],
  } }));
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('button', { name: '請款單', exact: true }).click();
  const select = page.locator('select').filter({ has: page.locator('option[value="VEN-1"]') }).first();
  const view = page.locator('#hidden-payment-view');
  try {
    await select.selectOption('VEN-1');
    await expect(view).toContainText('帳號：054035011911');
    await expect(view).toContainText('(013)');
    await select.selectOption('VEN-2');
    await expect(view).toContainText('帳號：123456789');
    await select.selectOption('VEN-3');
    await expect(view).toContainText('帳號：054-03-5011911');
    await expect(view).toContainText('(013)');
  } catch (error) {
    throw new Error(`選廠商失敗；頁面錯誤：${errors.join(' / ') || '無'}`, { cause: error });
  }
  assert.deepEqual(errors, []);
  console.log('PASS 選擇數字銀行欄位的廠商');

  const { deserializePaymentRequest } = await server.ssrLoadModule('/src/services/formAdapters.ts');
  const { formatPaymentBankAccount } = await server.ssrLoadModule('/src/utils/format.ts');
  const { getBankAccountKey } = await server.ssrLoadModule('/src/services/vendorSync.ts');
  const old = deserializePaymentRequest({ formType: 'payment_request', payloadJson: JSON.stringify({
    vendor: flat.vendorName, ...flat, bankAccount: { type: 'code', bankCode: 13, accountNumber: 54035011911 } }) });
  assert.equal(old.bankCode, '013');
  assert.equal(old.branchCode, '0021');
  assert.equal(old.bankAccount.accountNumber, '54035011911');
  assert.ok(formatPaymentBankAccount(old).includes('帳號：054035011911'));
  assert.equal(getBankAccountKey(old), '013|54035011911');
  const text = deserializePaymentRequest({ formType: 'payment_request', payloadJson: JSON.stringify({ bankCode: '004', accountNumber: '06910003556' }) });
  assert.equal(text.accountNumber, '06910003556', '文字帳號原樣保留');
  console.log('PASS 開啟含數字銀行欄位的舊單');
} finally {
  await browser?.close();
  await server.close();
}
