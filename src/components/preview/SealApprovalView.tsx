import React from 'react';
import { SealApprovalData } from '../../models/sealApproval';
import { parseDateParts } from '../../utils/date';

interface Props {
  data: SealApprovalData;
  id?: string;
}

// 固定用單色符號字型，避免 ☑ 被系統換成彩色表情符號
const SYMBOL_FONT = { fontFamily: '"Segoe UI Symbol", "Noto Sans Symbols 2", sans-serif' };

/** 估算說明折行後的列數：內文 12pt 時每列約 43 個全形字，半形字以半個計 */
const estimateRows = (line: string) => {
  const width = Array.from(line).reduce((sum, ch) => sum + (ch.charCodeAt(0) < 256 ? 0.5 : 1), 0);
  return Math.max(1, Math.ceil(width / 43));
};
const MAX_NORMAL_ROWS = 18;

export const SealApprovalView: React.FC<Props> = ({ data, id = 'seal-approval-view' }) => {
  const isQianCheng = data.types.includes('簽呈');
  const isYongYin = data.types.includes('用印');
  const isJieYin = data.types.includes('借印');

  const descLines = data.description ? data.description.split('\n') : [];
  // 動態留白，維持在單頁 A4 不溢出
  const displayLinesCount = Math.max(descLines.length, 6);
  const displayLines: string[] = [];
  for (let i = 0; i < displayLinesCount; i++) {
    displayLines.push(descLines[i] || '');
  }

  // 說明超過 18 列時縮小字級與列高，盡量維持列印單頁
  const compact = displayLines.reduce((sum, line) => sum + estimateRows(line), 0) > MAX_NORMAL_ROWS;

  const dateParts = parseDateParts(data.applyDate);
  const formattedDate = dateParts
    ? `${dateParts.year}年${dateParts.month}月${dateParts.day}日`
    : data.applyDate;

  return (
    <div
      id={id}
      className="bg-white text-slate-900 p-4 sm:p-6 mx-auto text-xs leading-normal border border-slate-300 shadow-sm print:border-none print:shadow-none print:p-0 print:w-full print:max-w-full"
      style={{
        width: '760px',
        boxSizing: 'border-box',
        fontFamily: '"BiauKai", "DFKai-SB", "PMingLiU", "MingLiU", serif',
      }}
    >
      {/* 頁首公司抬頭 */}
      <div className="text-center mb-1">
        <h1 className="text-[30px] leading-tight font-bold tracking-wider">{data.company || '昇陽開發實業股份有限公司'}</h1>
        <h2 className="text-[24px] leading-tight font-semibold tracking-widest mt-0.5">各項類別申請單</h2>
      </div>

      {/* 類別核取方塊 */}
      <div className="flex justify-center gap-14 py-1.5 mb-2 text-[20px] leading-tight font-semibold border-y-2 border-slate-900">
        <label className="flex items-center gap-2">
          <span className="text-[22px]" style={SYMBOL_FONT}>{isQianCheng ? '☑' : '☐'}</span> 簽呈
        </label>
        <label className="flex items-center gap-2">
          <span className="text-[22px]" style={SYMBOL_FONT}>{isYongYin ? '☑' : '☐'}</span> 用印
        </label>
        <label className="flex items-center gap-2">
          <span className="text-[22px]" style={SYMBOL_FONT}>{isJieYin ? '☑' : '☐'}</span> 借印
        </label>
      </div>

      {/* 主表格 */}
      <table className="w-full border-collapse border-2 border-slate-900 mb-2 text-[16px] leading-snug table-fixed">
        <colgroup>
          {[12, 13, 25, 13, 12, 25].map((w, i) => <col key={i} style={{ width: `${w}%` }} />)}
        </colgroup>
        <tbody>
          {/* 主旨與申請日 */}
          <tr>
            <td className="border border-slate-900 bg-slate-100 font-bold px-2.5 py-1 text-center tracking-wider">
              主 旨
            </td>
            <td colSpan={3} className="border border-slate-900 px-2.5 py-1 font-medium">
              {data.subject || ''}
            </td>
            <td className="border border-slate-900 bg-slate-100 font-bold px-2.5 py-1 text-center">
              申請日
            </td>
            <td className="border border-slate-900 px-2.5 py-1 text-center font-medium whitespace-nowrap">
              {formattedDate}
            </td>
          </tr>

          {/* 說明標題 */}
          <tr className="bg-slate-100">
            <td colSpan={6} className="border border-slate-900 font-bold px-3 py-0.5 text-center tracking-widest">
              說　　　　明
            </td>
          </tr>

          {/* 說明內容列 */}
          <tr>
            <td colSpan={6} className="border border-slate-900 p-0 align-top">
              <div className="divide-y divide-slate-200">
                {displayLines.map((line, idx) => (
                  <div key={idx} className={`px-2.5 text-slate-800 whitespace-pre-wrap break-words ${compact ? 'py-[2px] min-h-[22px] text-[13px]' : 'py-[3px] min-h-[28px]'}`}>
                    {line}
                  </div>
                ))}
              </div>
            </td>
          </tr>

          {/* 印章借出/歸還簽收 */}
          <tr className="h-[38px]">
            <td colSpan={3} rowSpan={2} className="border border-slate-900"></td>
            <td colSpan={2} className="border border-slate-900 bg-slate-100 font-bold px-2 text-center">印章借出簽收</td>
            <td className="border border-slate-900"></td>
          </tr>
          <tr className="h-[38px]">
            <td colSpan={2} className="border border-slate-900 bg-slate-100 font-bold px-2 text-center">印章歸還簽收</td>
            <td className="border border-slate-900"></td>
          </tr>

          {/* 簽核欄位：四格等寬 */}
          <tr className="text-center bg-slate-100 font-bold">
            <td colSpan={2} className="border border-slate-900 py-1">董事長</td>
            <td className="border border-slate-900 py-1">特助</td>
            <td colSpan={2} className="border border-slate-900 py-1">部門主管</td>
            <td className="border border-slate-900 py-1">經辦</td>
          </tr>
          <tr className="h-[76px]">
            <td colSpan={2} className="border border-slate-900"></td>
            <td className="border border-slate-900"></td>
            <td colSpan={2} className="border border-slate-900"></td>
            <td className="border border-slate-900"></td>
          </tr>
          <tr>
            <td colSpan={5} className="border border-slate-900"></td>
            <td className="border border-slate-900 text-[12px] text-slate-600 py-0.5 text-center">合約正本領取簽收</td>
          </tr>
          <tr className="h-[34px]">
            <td colSpan={5} className="border border-slate-900"></td>
            <td className="border border-slate-900"></td>
          </tr>
        </tbody>
      </table>

      {/* 注意事項 */}
      <div className="text-[13px] text-slate-600 mb-1.5 leading-tight">
        <p className="font-bold text-slate-800">注意事項：</p>
        <p>一、簽呈取代用印申請，請同時勾選簽呈+用印，合約附件需一式兩份。</p>
        <p>二、採購簽呈需附至少三家(經辦二家,財務一家)廠商報價單，並將比價結果於簽呈上說明。</p>
      </div>

      {/* 編號區域 */}
      <table className="w-full border-collapse border border-slate-900 text-[13px] text-center">
        <thead>
          <tr className="bg-slate-100 font-bold">
            <td className="border border-slate-900 p-0.5 w-1/3">財產編號(財務單位)</td>
            <td className="border border-slate-900 p-0.5 w-1/3">簽呈申請編號(歸檔單位)</td>
            <td className="border border-slate-900 p-0.5 w-1/3">用印申請編號(用印單位)</td>
          </tr>
        </thead>
        <tbody>
          <tr className="h-[30px]">
            <td className="border border-slate-900"></td>
            <td className="border border-slate-900"></td>
            <td className="border border-slate-900"></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};
