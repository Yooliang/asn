import { clock } from './time.js';

export function alarmText({ stale, at, lost, shortUntil, now }) {
  const short = shortUntil > now ? `GitHub 額度不足，${clock(shortUntil)} 恢復` : '';
  if (stale) return `資料停在 ${clock(at)}，${short || '工作機可能沒開'}`;
  if (lost) return '跟主控台的連線斷了，正在重新連接';
  return short && `${short}；這段時間只顧合併，機器和排隊先不更新`;
}
