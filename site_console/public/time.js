const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false });
const md = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric' });

export const clock = (ms) => hm.format(ms);
export const day = (ms) => md.format(ms);

export function minutes(ms) {
  const m = Math.floor(Math.max(0, ms) / 60_000);
  if (m < 1) return '不到 1 分';
  if (m < 60) return `${m} 分`;
  const rest = m % 60;
  return rest ? `${Math.floor(m / 60)} 時 ${rest} 分` : `${Math.floor(m / 60)} 小時`;
}

export function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 120) return `${s} 秒前`;
  return s < 3600 ? `${Math.floor(s / 60)} 分鐘前` : `${Math.floor(s / 3600)} 小時前`;
}

let offset = 0;
export const clockOffset = () => offset;
export async function syncClock() {
  try {
    const res = await fetch(`icon.svg?t=${Date.now()}`, { cache: 'no-store' });
    const server = Date.parse(res.headers.get('date') ?? '');
    const diff = server - Date.now();
    offset = Number.isFinite(diff) && Math.abs(diff) > 30_000 ? diff : 0;
    if (offset) console.info('[主控台] 這台裝置的時鐘差了', Math.round(offset / 1000), '秒，已校正');
  } catch (e) {
    console.info('[主控台] 時鐘校正失敗，先用裝置時間', e);
  }
}
