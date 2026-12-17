/** 網頁顯示用的版本資訊（建置時由 vite.config.ts 注入） */

const buildTime = new Date(__APP_BUILD_TIME__);

const buildTimeText = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
}).format(buildTime);

export const appVersion = {
  version: __APP_VERSION__,
  commit: __APP_COMMIT__,
  isDev: __APP_IS_DEV__,
  buildTimeText,
  /** 例：v1.0.0 · 62134a6 */
  shortLabel: `v${__APP_VERSION__}${__APP_COMMIT__ ? ` · ${__APP_COMMIT__}` : ''}${__APP_IS_DEV__ ? ' · 開發中' : ''}`,
  /** 滑鼠停留時顯示的完整說明 */
  detail: [
    `版本：v${__APP_VERSION__}`,
    `Commit：${__APP_COMMIT__ || '未知'}`,
    `建置時間：${buildTimeText}（台北時間）`,
    __APP_IS_DEV__ ? '環境：本機開發伺服器' : '環境：正式建置',
  ].join('\n'),
};
