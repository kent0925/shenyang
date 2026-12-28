// 項目開頭：1. / 1、/ 1) / (1) / 一、/（一）/ ① / 項目符號
const ITEM_START = /^\s*(?:\d{1,2}\s*[.．、)）]|[(（]\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*[)）]|[一二三四五六七八九十]+\s*[、.．]|[①-⑳]|[-•●■◆※*])/;

/**
 * 將請款說明轉為列印用的各行：編號項目之後、非編號開頭的行接回該項目。
 * 空白行會結束項目；第一個編號項目之前的行維持原樣。只影響顯示，不改存檔文字。
 */
export function mergeDescriptionLines(description: string): string[] {
  if (!description) return [];
  const result: string[] = [];
  let inItem = false;
  for (const line of description.split(/\r?\n/)) {
    if (!line.trim()) {
      inItem = false;
      result.push(line);
    } else if (ITEM_START.test(line)) {
      inItem = true;
      result.push(line);
    } else if (inItem) {
      const previous = result[result.length - 1].trimEnd();
      const next = line.trim();
      // 英文單字之間補空白，中文與數字直接相接
      const separator = /[A-Za-z]$/.test(previous) && /^[A-Za-z]/.test(next) ? ' ' : '';
      result[result.length - 1] = previous + separator + next;
    } else {
      result.push(line);
    }
  }
  return result;
}
