/**
 * 解析日期字串為西元年月日及民國年
 */
export interface DateParts {
  year: number;       // 西元
  rocYear: number;    // 民國年（西元 - 1911）
  month: number;
  day: number;
}

/** Date inputs use the user's local calendar date, rather than UTC. */
export function formatLocalDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function getDatabaseYearOptions(years: number[], ...additionalYears: number[]): number[] {
  return [...new Set([...years, ...additionalYears])]
    .filter(year => Number.isInteger(year) && year >= 1900 && year <= 2100)
    .sort((a, b) => b - a);
}

export function parseDateParts(dateStr: string): DateParts | null {
  if (!dateStr) return null;
  const parts = dateStr.split('-');
  if (parts.length !== 3) return null;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const d = parseInt(parts[2], 10);
  if (isNaN(y) || isNaN(m) || isNaN(d)) return null;

  return {
    year: y,
    rocYear: y - 1911,
    month: m,
    day: d,
  };
}

export function formatDateSlash(dateStr: string): string {
  if (!dateStr) return '';
  return dateStr.replace(/-/g, '/');
}
