import { Search, X } from 'lucide-react';

export const masterToolbarClass = 'flex flex-col items-stretch justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:flex-row sm:flex-wrap sm:items-center sm:p-4';
export const masterAddButtonClass = 'inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800';

export function MasterSearch({ value, onChange, label, placeholder }: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <div className="relative w-full min-w-0 flex-1 sm:min-w-48 sm:max-w-md">
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
      <input
        type="search"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={event => onChange(event.target.value)}
        className="w-full appearance-none rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-10 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" aria-label="清除搜尋" onClick={() => onChange('')}
          className="absolute inset-y-0 right-0 grid w-9 place-items-center rounded-r-lg text-slate-600 hover:bg-slate-100">
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
