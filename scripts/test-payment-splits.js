// 分次付款：計算、舊資料相容，以及填單 → 預覽 → Excel → 存檔
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import JSZip from 'jszip';
import { createServer } from 'vite';

const company = '昇陽開發實業股份有限公司';
const project = { company, projectId: 'PRJ-1', projectName: '測試工程', status: 'active' };
const sub = { projectId: 'PRJ-1', subProjectId: 'SUB-A', subProjectName: 'A棟', status: 'active' };
const budget = { ...project, ...sub, budgetItemId: 'BUD-2026-000001', itemName: 'A棟結構', status: 'active', budgetAmount: 2000000, terminatedAmount: 0 };
const vendor = { vendorId: 'VEN-1', vendorName: '測試工程行', isActive: true };

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  const splits = await server.ssrLoadModule('/src/services/paymentSplits.ts');
  const { createInitialPaymentRequestData: initial } = await server.ssrLoadModule('/src/models/paymentRequest.ts');
  const { serializePaymentRequest, deserializePaymentRequest } = await server.ssrLoadModule('/src/services/formAdapters.ts');
  const split = (method, amount, dueDate = '') => ({ method, amount, dueDate });
  const base = { ...initial(), dueDate: '2026-12-31', currentAmount: '1,000', retentionAmount: '100' };

  assert.equal(splits.applyPaymentSplits(base), base, '未分次時原樣輸出');
  assert.deepEqual(splits.validatePaymentSplits(base), {});
  const ok = { ...base, paymentSplits: [split('postDatedCheck', '399.9', '2027-01-31'), split('wireTransfer', '500.1', '2027-01-05')] };
  assert.deepEqual(splits.validatePaymentSplits(ok), {}, '合計比對實付（扣除保留款），小數無誤差');
  const printed = splits.applyPaymentSplits(ok);
  assert.equal(printed.dueDate, '2027-01-05');
  assert.equal(printed.specialRequirements.postDatedDate, '2027-01-31');
  assert.ok(printed.specialRequirements.wireTransfer && printed.specialRequirements.postDatedCheck);
  assert.ok(splits.validatePaymentSplits({ ...ok, currentAmount: '2000' }).paymentSplits, '請款額變動後須重新分配');
  assert.ok(splits.validatePaymentSplits({ ...base, paymentSplits: [split('wireTransfer', '900')] }).paymentSplits, '至少兩次');
  assert.ok(splits.validatePaymentSplits({ ...base, paymentSplits: [split('wireTransfer', '1000'), split('wireTransfer', '-100')] })['paymentSplits.1.amount']);
  assert.ok(splits.validatePaymentSplits({ ...base, paymentSplits: [split('postDatedCheck', '400'), split('wireTransfer', '500')] })['paymentSplits.0.dueDate']);
  assert.deepEqual(splits.paymentSplitLines(ok).slice(0, 2), ['【分次付款】次別｜付款方式｜金額｜到期日', '第 1 次｜遠期支票｜399.9｜116/1/31'], '沒填事項時維持原欄位');
  const multi = { ...base, extraAllocations: [{ currentAmount: '100' }], paymentSplits: [split('wireTransfer', '600'), split('wireTransfer', '400')] };
  assert.deepEqual(splits.validatePaymentSplits(multi), {}, '合併多分案以全部分案實付合計比對');
  const firstRequest = splits.buildSplitRequest({ ...ok, paymentSplits: [...ok.paymentSplits] }, 0, 'FRM-1', { claim: 500, retention: 50, advance: 0, penalty: 0 });
  assert.equal(firstRequest.data.currentAmount, '399.9');
  assert.deepEqual(firstRequest.previous, { claim: 600, retention: 150, advance: 0, penalty: 0 }, '累計含前期與保留款，扣除後面次數');
  const restore = data => deserializePaymentRequest({ formType: 'payment_request', payloadJson: serializePaymentRequest(data).payloadJson });
  assert.deepEqual(restore(ok).paymentSplits, ok.paymentSplits);
  assert.equal(restore(base).paymentSplits, undefined, '舊單沒有分次付款');
  console.log('PASS rules: totals, validation, print mapping and saved-form compatibility');

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ timezoneId: 'Asia/Taipei', viewport: { width: 1280, height: 1100 } });
  page.setDefaultTimeout(10000);
  await page.clock.setFixedTime(new Date('2026-12-10T04:00:00Z'));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  let lastSaved;
  const actions = [];
  await page.route('**/api/backend', async route => {
    const { action, payload } = route.request().postDataJSON();
    actions.push(action);
    if (action === 'saveForm') lastSaved = payload;
    const data = {
      listProjects: [project], listSubProjects: [sub], listBudgetItems: [budget], listVendors: [vendor],
      saveForm: { ...project, ...sub, formId: 'FRM-2026-000010', formType: 'payment_request', version: 1, status: 'submitted' },
      archiveFormFiles: {},
    };
    await route.fulfill({ json: { ok: true, data: data[action] ?? [] } });
  });
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('button', { name: '請款單', exact: true }).click();
  for (const value of [project.projectId, sub.subProjectId, budget.budgetItemId, vendor.vendorId]) {
    await page.locator('select').filter({ has: page.locator(`option[value="${value}"]`) }).first().selectOption(value);
  }
  await page.locator('#payment-current-amount').fill('1015035');
  await page.getByPlaceholder('會館3F室外機馬達').fill('1.依合約付款');

  await page.getByRole('radio', { name: '分次付款' }).check();
  const first = page.getByRole('group', { name: '第 1 次付款' });
  const second = page.getByRole('group', { name: '第 2 次付款' });
  await first.getByLabel('事項').fill('簽約訂金');
  await first.getByLabel('金額 *').fill('500000');
  await first.getByLabel('到期日').fill('2026-12-31');
  await second.getByLabel('付款方式').selectOption('postDatedCheck');
  await second.getByLabel('金額 *').fill('500000');
  await expect(page.getByText('尚差 NT$ 15,035')).toBeVisible();

  await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
  await expect(page.getByText('分次付款合計 NT$ 1,000,000 須等於實付金額 NT$ 1,015,035').first()).toBeVisible();
  await expect(second.getByText('請填寫第 2 次付款的遠期支票到期日')).toBeVisible();
  assert.equal(lastSaved, undefined, '合計不符時不可存檔');

  await page.getByRole('button', { name: '第 2 次付款填入剩餘金額' }).click();
  await expect(second.getByLabel('金額 *')).toHaveValue('515,035');
  await second.getByLabel('到期日').fill('2027-01-31');
  await expect(page.getByText('金額相符')).toBeVisible();
  if (process.env.SHOT) await page.getByRole('heading', { name: '付款方式', exact: true }).locator('..').screenshot({ path: `${process.env.SHOT}-form.png` });
  console.log('PASS form: mismatch blocks saving, remaining amount fills in');

  await page.getByRole('button', { name: '預覽', exact: true }).click();
  const view = page.locator('#modal-payment-view');
  await view.waitFor();
  const rows = await view.locator('td.desc-line-border').allTextContents();
  assert.deepEqual(rows.slice(0, 4), ['【分次付款】付款方式事項金額到期日', '第 1 次匯款簽約訂金500,000115/12/31', '第 2 次遠期支票—515,035116/1/31', '1.依合約付款']);
  if (process.env.SHOT) await view.screenshot({ path: `${process.env.SHOT}-view.png` });

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '下載 Excel', exact: true }).click();
  const zip = await JSZip.loadAsync(await readFile(await (await download).path()));
  const xml = await zip.file('xl/worksheets/sheet1.xml').async('text') + (await zip.file('xl/sharedStrings.xml')?.async('text') ?? '');
  assert.ok(xml.includes('第 1 次｜匯款｜簽約訂金｜500,000｜115/12/31'));
  assert.ok(xml.includes('第 2 次｜遠期支票｜—｜515,035｜116/1/31'));
  for (const [id, checked] of [[4, true], [5, true], [3, false]]) {
    const prop = await zip.file(`xl/ctrlProps/ctrlProp${id}.xml`).async('text');
    assert.equal(/checked="Checked"/.test(prop), checked, `Excel 核取方塊 ${id}`);
  }
  await page.getByRole('button', { name: '關閉預覽', exact: true }).click();
  console.log('PASS preview and Excel: split details and both payment methods checked');

  await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
  await expect.poll(() => lastSaved?.amount, { timeout: 20000 }).toBe(1015035);
  assert.deepEqual(JSON.parse(lastSaved.payloadJson).paymentSplits, [
    { ...split('wireTransfer', '500,000', '2026-12-31'), note: '簽約訂金' }, split('postDatedCheck', '515,035', '2027-01-31'),
  ]);
  console.log('PASS save: one form, full claim amount and split payload');
  // 由已存檔的單產生第 2 次付款請款單
  const create = page.getByRole('button', { name: '產生第 2 次付款請款單' });
  await expect(create).toBeEnabled({ timeout: 20000 });
  await expect(page.getByRole('button', { name: '存檔並歸檔', exact: true })).toBeEnabled({ timeout: 20000 });
  const before = actions.length;
  await create.click();
  const dialog = page.getByRole('dialog', { name: '第 2 次付款請款單' });
  await expect(dialog.getByLabel('申請日期')).toHaveValue('2026-12-10');
  await expect(view.getByRole('cell', { name: '515,035', exact: true })).toHaveCount(2);
  await expect(view.getByRole('cell', { name: '1,015,035', exact: true })).toHaveCount(3);
  await expect(view.getByRole('cell', { name: '984,965', exact: true })).toBeVisible();
  await expect(view).not.toContainText('【分次付款】');
  await expect(view).toContainText('1.依原請款單 FRM-2026-000010（115/12/10 申請，實付總額 1,015,035 元，分 2 次付款）辦理。');
  await dialog.getByLabel('請款說明').fill('1.已完工，申請第 2 次付款');
  await expect(view).toContainText('1.已完工，申請第 2 次付款');
  if (process.env.SHOT) await dialog.screenshot({ path: `${process.env.SHOT}-second.png` });
  const save = async name => {
    const waiting = page.waitForEvent('download');
    await dialog.getByRole('button', { name, exact: true }).click();
    const file = await waiting;
    assert.match(file.suggestedFilename(), /_第2次付款\.(xlsx|pdf)$/);
    await expect(dialog.getByRole('button', { name, exact: true })).toBeEnabled();
    return readFile(await file.path());
  };
  const secondXml = await (await JSZip.loadAsync(await save('下載 Excel'))).file('xl/worksheets/sheet1.xml').async('text');
  assert.match(secondXml, /<c r="H13"[^>]*>.*?<v>515035<\/v>/);
  assert.match(secondXml, /SUM\(H13,500000\)/);
  const pdf = await save('下載 PDF');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  if (process.env.SHOT) await (await import('node:fs/promises')).writeFile(`${process.env.SHOT}-second.pdf`, pdf);
  await dialog.getByRole('button', { name: '關閉預覽' }).click();
  assert.deepEqual(actions.slice(before).filter(action => !action.startsWith('list')), [], '不可寫入後端');
  await expect(page.locator('#payment-current-amount')).toHaveValue('1,015,035');
  await expect(first.getByLabel('金額 *')).toHaveValue('500,000');
  console.log('PASS second payment: printable request, correct cumulative, no writes and original unchanged');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}
