// 請款說明列印斷行合併：單元案例 + 實際預覽畫面
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';

const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
await server.listen();
let browser;
try {
  const { mergeDescriptionLines: merge } = await server.ssrLoadModule('/src/utils/description.ts');
  const source = '1.已實收到備查\n2.已實收到申請用水備查\n3.申請第二期款（尾款）：本案用水計畫獲主管機關（自來水公司）核定時，甲方支付剩餘合約含稅總額之\n70%，計新台幣 1,015,035 元整。';
  const merged = merge(source);
  assert.equal(merged.length, 3);
  assert.ok(merged[2].endsWith('總額之70%，計新台幣 1,015,035 元整。'));
  assert.deepEqual(merge(''), []);
  assert.deepEqual(merge('馬達維修\n更換零件'), ['馬達維修', '更換零件'], '沒有編號時不合併');
  assert.deepEqual(merge('說明：\n1.甲\n乙\n丙'), ['說明：', '1.甲乙丙']);
  assert.deepEqual(merge('1.甲\n\n備註'), ['1.甲', '', '備註'], '空白行保留斷行');
  assert.deepEqual(merge('一、甲\r\n  乙\r\n（二）丙\r\n(3)丁\r\n4、戊\r\n①己'), ['一、甲乙', '（二）丙', '(3)丁', '4、戊', '①己']);
  assert.deepEqual(merge('1.air\nconditioner'), ['1.air conditioner']);

  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  await page.route('**/api/**', route => route.fulfill({ json: { ok: true, data: [] } }));
  await page.goto(server.resolvedUrls.local[0]);
  await page.getByRole('navigation', { name: '主要導覽' }).getByRole('button', { name: '請款單', exact: true }).click();
  const input = page.getByPlaceholder('會館3F室外機馬達');
  await input.fill(source);
  // PDF 直接讀取這個隱藏容器，與預覽、列印共用同一個元件
  const view = page.locator('#hidden-payment-view');
  await view.getByText('70%，').waitFor({ state: 'attached' });
  const rows = await view.locator('td.desc-line-border').allTextContents();
  assert.equal(await input.inputValue(), source, '輸入文字不變');
  assert.deepEqual(rows.slice(0, 4), [...merged, '']);
  console.log('PASS 請款說明斷行合併');
} finally {
  await browser?.close();
  await server.close();
}
