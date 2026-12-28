const BANK_TEXT_FIELDS = ['bankName', 'branchName', 'branch', 'accountName', 'accountNumber'] as const;

/** 試算表會把純數字的代碼存成數字並去掉前導 0；數字型別時補回固定碼數，文字原樣保留。 */
function codeText(value: unknown, length: number): string {
  return typeof value === 'number' ? String(value).padStart(length, '0') : String(value ?? '');
}

/** 將來源資料的銀行欄位統一轉為文字；不存在的欄位不新增。 */
export function normalizeBankFields<T extends object>(source: T): T {
  const result = { ...source } as Record<string, unknown>;
  if ('bankCode' in result) result.bankCode = codeText(result.bankCode, 3);
  if ('branchCode' in result) result.branchCode = codeText(result.branchCode, 4);
  for (const field of BANK_TEXT_FIELDS) {
    if (field in result) result[field] = String(result[field] ?? '');
  }
  return result as T;
}
