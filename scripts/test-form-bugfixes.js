import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium, expect } from '@playwright/test';

// Local browser + synthetic responses only. Deferred responses reproduce races.
const server = await createServer({ server: { host: '127.0.0.1', port: 5194, strictPort: true } });
await server.listen();
const origin = 'http://127.0.0.1:5194';
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const taxInput = page => page.getByPlaceholder('8 碼數字');
const vendorInput = page => page.getByPlaceholder('請輸入廠商全名或個人受款姓名');
const subjectInput = page => page.getByPlaceholder('例如：紅淡山鑽探工程報價、辦公室租賃合約續約');
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const errors = [];
  const newPage = async () => {
    const page = await browser.newPage({ timezoneId: 'Asia/Taipei' });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/backend', route => route.fulfill({ json: { ok: true, data: [] } }));
    return page;
  };

  const dates = await newPage();
  await dates.clock.setFixedTime(new Date('2026-11-17T17:00:00Z'));
  dates.on('dialog', dialog => dialog.accept());
  await dates.goto(origin);
  await expect(dates.locator('input[type=date]').first()).toHaveValue('2026-11-18');
  await dates.getByRole('button', { name: '請款單', exact: true }).click();
  await expect(dates.locator('input[type=date]').first()).toHaveValue('2026-11-18');
  await dates.clock.setFixedTime(new Date('2026-12-31T17:00:00Z'));
  await dates.getByRole('button', { name: '開新表單', exact: true }).click();
  await expect(dates.locator('input[type=date]').first()).toHaveValue('2027-01-01');
  await dates.getByRole('button', { name: '用印／簽呈', exact: true }).click();
  await dates.getByRole('button', { name: '開新表單', exact: true }).click();
  await expect(dates.locator('input[type=date]').first()).toHaveValue('2027-01-01');
  const years = await dates.evaluate(async () => {
    const adapters = await import('/src/services/formAdapters.ts');
    const seal = (await import('/src/models/sealApproval.ts')).createInitialSealApprovalData();
    const payment = (await import('/src/models/paymentRequest.ts')).createInitialPaymentRequestData();
    return {
      newSeal: adapters.serializeSealApproval(seal).year,
      oldSeal: adapters.serializeSealApproval(seal, 'FRM-2026-000001', 1).year,
      newPayment: adapters.serializePaymentRequest(payment).year,
      oldPayment: adapters.serializePaymentRequest(payment, 'FRM-2026-000002', 1).year,
    };
  });
  assert.deepEqual(years, { newSeal: 2027, oldSeal: 2026, newPayment: 2027, oldPayment: 2026 });
  await dates.route('**/api/backend', route => route.fulfill({ json: { ok: true, data: [{ taxId: 830863 }] } }));
  const restoredTaxIds = await dates.evaluate(async () => {
    const { deserializePaymentRequest, serializePaymentRequest } = await import('/src/services/formAdapters.ts');
    const { backendStorageService } = await import('/src/services/backendStorage.ts');
    const { invalidateReadCache } = await import('/src/services/backendClient.ts');
    invalidateReadCache(); // 此頁先前已快取空白廠商清單，改用新的模擬回應
    const [vendor] = await backendStorageService.listVendors();
    const fromSnapshot = deserializePaymentRequest({ formType: 'payment_request', payloadJson: '{"vendorTaxId":830863}' });
    const fromForm = deserializePaymentRequest({ formType: 'payment_request', payloadJson: '{}', vendorTaxId: '830863' });
    return [vendor.taxId, fromSnapshot.vendorTaxId, fromForm.vendorTaxId, serializePaymentRequest({ ...fromForm, vendorTaxId: '' }).vendorTaxId];
  });
  assert.deepEqual(restoredTaxIds, ['00830863', '00830863', '00830863', '']);
  await dates.close();
  console.log('PASS local dates: Taiwan early morning, next-day/year reset and original storage year for both forms');

  const lookup = await newPage();
  const queryGate = deferred();
  await lookup.route('**/api/company?*', async route => {
    await queryGate.promise;
    await route.fulfill({ json: { found: true, taxId: '24536806', entityType: 'company', name: 'LOOKUP VENDOR' } });
  });
  await lookup.goto(origin);
  await lookup.getByRole('button', { name: '請款單', exact: true }).click();
  const requested = lookup.waitForRequest('**/api/company?*');
  await taxInput(lookup).fill('24536806');
  await requested;
  const department = lookup.getByPlaceholder('例如：工務部、財務部、總管理處');
  await department.fill('NEW DEPARTMENT');
  await lookup.getByPlaceholder('合約或訂單編號').fill('NEW CONTRACT');
  queryGate.resolve();
  await expect(vendorInput(lookup)).toHaveValue('LOOKUP VENDOR');
  await expect(department).toHaveValue('NEW DEPARTMENT');
  await expect(lookup.getByPlaceholder('合約或訂單編號')).toHaveValue('NEW CONTRACT');
  await lookup.close();
  console.log('PASS delayed tax lookup preserves fields entered while the request is pending');

  for (const type of ['seal', 'payment']) {
    const page = await newPage();
    const saveGate = deferred(), lateLookup = deferred(), lookupDone = deferred();
    let saved, archived;
    let rejectSave = type === 'payment';
    const alerts = [];
    page.on('dialog', dialog => { alerts.push(dialog.message()); return dialog.accept(); });
    // Capture the actual snapshot used by each generator without downloading large files.
    await page.route('**/src/generators/excel/sealApprovalExcel.ts', route => route.fulfill({ contentType: 'application/javascript',
      body: 'export async function generateSealApprovalExcel(data){return new Blob([data.subject])}' }));
    await page.route('**/src/generators/excel/paymentRequestExcel.ts', route => route.fulfill({ contentType: 'application/javascript',
      body: 'export async function generatePaymentRequestExcel(data){return new Blob([data.vendor])}' }));
    await page.route('**/src/generators/pdf/pdfHelper.ts', route => route.fulfill({ contentType: 'application/javascript',
      body: 'export async function generatePdfFromElement(el){return new Blob([el.textContent])}' }));
    await page.route('**/api/company?*', async route => {
      await lateLookup.promise;
      await route.fulfill({ json: { found: true, taxId: '00830863', entityType: 'company', name: 'LATE VENDOR' } });
      lookupDone.resolve();
    });
    await page.route('**/api/backend', async route => {
      const { action, payload } = route.request().postDataJSON();
      let data = [];
      if (action === 'listProjects') data = [{ projectId: 'PRJ-1', projectName: 'Test project', company: '昇陽開發實業股份有限公司', status: 'active' }];
      if (action === 'listSubProjects') data = [{ projectId: 'PRJ-1', subProjectId: 'SUB-1', subProjectName: 'Test subproject', status: 'active' }];
      if (action === 'saveForm') {
        if (rejectSave) {
          rejectSave = false;
          return route.fulfill({ status: 400, json: { ok: false, error: { code: 'VALIDATION_ERROR', message: '請款廠商與預算項目指定承攬廠商不符' } } });
        }
        saved = payload;
        await saveGate.promise;
        data = { ...payload, formId: 'FRM-2026-000001', version: 1 };
      }
      if (action === 'archiveFormFiles') { archived = payload; data = {}; }
      await route.fulfill({ json: { ok: true, data } });
    });
    await page.goto(origin);
    let input;
    if (type === 'seal') {
      input = subjectInput(page);
      await input.fill('ORIGINAL SUBJECT');
    } else {
      await page.getByRole('button', { name: '請款單', exact: true }).click();
      await page.locator('select').filter({ hasText: 'Test project' }).selectOption('PRJ-1');
      await page.locator('select').filter({ hasText: 'Test subproject' }).selectOption('SUB-1');
      input = vendorInput(page);
      await input.fill('ORIGINAL VENDOR');
      await page.getByPlaceholder('0', { exact: true }).first().fill('100');
      await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
      const saveError = page.locator('footer').getByRole('alert');
      await expect(saveError).toContainText('請選擇預算項目');
      assert.equal(rejectSave, true);
      await page.locator('input[name=budgetType][value=unbudgeted]').check();
      await taxInput(page).fill('123');
      await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
      await expect(saveError).toContainText('請輸入完整的 8 碼統一編號', { timeout: 3000 });
      await expect(saveError).toBeInViewport({ ratio: 1 });
      await expect(taxInput(page)).toHaveAttribute('aria-invalid', 'true');
      await expect(taxInput(page)).toHaveAccessibleDescription('請輸入完整的 8 碼統一編號');
      await taxInput(page).fill('11111111');
      await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
      await expect(saveError).toContainText('統一編號檢核碼不符');
      assert.equal(saved, undefined);
      const request = page.waitForRequest('**/api/company?*');
      await taxInput(page).fill('00830863');
      await request;
      await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
      await expect(saveError).toContainText('請款廠商與預算項目指定承攬廠商不符');
      assert.equal(archived, undefined);
    }
    const saving = page.waitForRequest(request => request.url().endsWith('/api/backend') && request.postDataJSON().action === 'saveForm');
    await page.getByRole('button', { name: '存檔並歸檔', exact: true }).click();
    await saving;
    await expect(page.locator('footer').getByRole('alert')).toHaveCount(0);
    await expect(input).toBeDisabled();
    await expect(page.getByRole('button', { name: '開新表單', exact: true })).toBeDisabled();
    if (type === 'payment') {
      lateLookup.resolve();
      await lookupDone.promise;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(input).toHaveValue('ORIGINAL VENDOR');
    }
    saveGate.resolve();
    await page.getByText('表單已儲存，Excel 與 PDF 已歸檔並開始下載。', { exact: true }).waitFor();
    const payload = JSON.parse(saved.payloadJson);
    if (type === 'payment') {
      assert.equal(saved.vendorTaxId, '00830863');
      assert.equal(payload.vendorTaxId, '00830863');
    }
    const original = type === 'seal' ? payload.subject : payload.vendor;
    assert.equal(Buffer.from(archived.excel.base64, 'base64').toString(), original);
    assert.ok(Buffer.from(archived.pdf.base64, 'base64').toString().includes(original));
    assert.ok(!Buffer.from(archived.pdf.base64, 'base64').toString().includes('LATE VENDOR'));
    assert.deepEqual(alerts, []);
    await expect(input).toBeEnabled();
    await page.close();
    console.log('PASS ' + type + ': save lock, stable database/Excel/PDF content, delayed callback protection and unlock');
  }
  assert.deepEqual(errors, []);
  console.log('PASS no browser runtime errors');
} finally {
  await browser?.close();
  await server.close();
}
