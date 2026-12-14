// 冒煙探測「某台電腦額度讀不到：設備列多一行原因與最後成功時間」（probe.quotafail，#3196）。
// test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）。不帶截圖（不動 ui-shots-diff 的基準）。
// 後台名單裡某一台的 nodes[] 帶 quota_fail、quota_ok_at：那一台那一列的「名稱＋鈕」下面多一行灰色小字；別台、別列都沒有。
// 單元測試（device-rows-2111、account-card-2698）守字與規則；這裡在真瀏覽器量排版：電腦與手機（含 360px 窄螢幕）不擠破、不超出卡片、不是紅字、鈕沒有被擠歪。
import { CATCH_END_JS, PAGE_OVERFLOW_JS, SLEEP_JS, VIS_OFFSET_JS, openSettingRowJs } from '../smoke-probe-js.mjs'

export const quotafailProbeSource = ({ quotafail, open = '' }) => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_OFFSET_JS}
  const mobile = ${JSON.stringify(quotafail)} === 'mobile', open = ${JSON.stringify(open)};
  ${openSettingRowJs()}
  const box = mobile ? '.m-dv-my' : '.dv-my';
  let notes = [];
  for (let i = 0; i < 80 && !notes.length; i++) { notes = [...document.querySelectorAll(box + ' .asn-acct-quotafail')].filter(vis); if (!notes.length) await sleep(100) }
  if (!notes.length) return { ok: false, why: '後台說有一台額度讀不到，設備列卻沒有那一行說明' };
  if (notes.length !== 1) return { ok: false, why: '只有一台回報問題，說明卻有 ' + notes.length + ' 行' };
  const note = notes[0], row = note.closest('.asn-acct-devrow'), card = note.closest('.asn-acct'), dev = row.querySelector('.asn-acct-dev');
  const text = note.textContent.trim();
  if (!/^額度暫時讀不到（查詢太頻繁，會自動重試），最後成功讀到是 \\d+ (分鐘|小時|天)前$/.test(text)) return { ok: false, why: '說明的字不對：' + text };
  if (/rate_limited|quota_fail|quota_ok_at|timeout|unavailable|login_expired|HTTP|429/.test(note.textContent)) return { ok: false, why: '畫面上出現了代碼：' + text };
  if (note.getAttribute('role')) return { ok: false, why: '說明不該是狀態框（role=' + note.getAttribute('role') + '）' };
  const cs = getComputedStyle(note), rgb = (cs.color.match(/[\\d.]+/g) || []).map(Number);
  if (rgb[0] > 170 && rgb[1] < 90 && rgb[2] < 90) return { ok: false, why: '說明是紅字：' + cs.color + '（原因是一般說明，不是錯誤）' };
  const label = row.querySelector('.asn-acct-devlabel');
  if (parseFloat(cs.fontSize) > parseFloat(getComputedStyle(label).fontSize) + 0.1) return { ok: false, why: '說明的字比設備名還大：' + cs.fontSize };
  // 位置：在同一列「名稱＋鈕」那一行的下面、整個落在這一列與卡片裡，整句看得到（沒被切）
  const n = note.getBoundingClientRect(), d = dev.getBoundingClientRect(), r = row.getBoundingClientRect(), k = card.getBoundingClientRect();
  if (n.top < d.bottom - 1) return { ok: false, why: '說明沒有在名稱與鈕那一行的下面（說明上緣 ' + Math.round(n.top) + '、那一行下緣 ' + Math.round(d.bottom) + '）' };
  if (n.bottom > r.bottom + 1 || n.left < r.left - 0.5 || n.right > r.right + 0.5) return { ok: false, why: '說明超出它那一列' };
  if (n.right > k.right + 0.5 || n.left < k.left - 0.5) return { ok: false, why: '說明超出帳號卡：' + Math.round(n.left) + '–' + Math.round(n.right) + '、卡片 ' + Math.round(k.left) + '–' + Math.round(k.right) };
  if (note.scrollWidth > note.clientWidth + 1) return { ok: false, why: '說明的字被切掉了' };
  // 同一列的鈕沒有被擠歪：尺寸照舊（電腦 92×28、手機 100×40），和同卡其他列的鈕右緣一致
  const btn = row.querySelector('.dv-devbtn');
  if (!btn) return { ok: false, why: '那一列沒有鈕' };
  const W = mobile ? 100 : 92, H = mobile ? 40 : 28, b = btn.getBoundingClientRect();
  if (Math.abs(b.width - W) > 0.6 || Math.abs(b.height - H) > 0.6) return { ok: false, why: '鈕被擠變形：' + Math.round(b.width) + '×' + Math.round(b.height) + '，應為 ' + W + '×' + H };
  for (const o of [...card.querySelectorAll('.dv-devbtn')].filter(vis)) {
    if (Math.abs(o.getBoundingClientRect().right - b.right) > 0.6) return { ok: false, why: '這一列的鈕和同卡別列的鈕沒有在同一欄（右緣不一致）' };
  }
  // 卡片裡看得到的東西都不超出卡片
  for (const e of [...card.querySelectorAll('*')].filter(vis)) { const er = e.getBoundingClientRect(); if (er.width && (er.right > k.right + 0.5 || er.left < k.left - 0.5)) return { ok: false, why: '「' + (e.textContent.trim().slice(0, 20) || e.className) + '」（' + e.className + '）超出帳號卡' } }
  ${PAGE_OVERFLOW_JS}
  const rows = [...card.querySelectorAll('.asn-acct-devrow')].filter(vis).length;
  return { ok: true, why: (mobile ? '手機' : '電腦') + '：' + rows + ' 列裡只有「' + label.textContent.trim() + '」那列有說明（' + Math.round(n.width) + '×' + Math.round(n.height) + '，' + cs.fontSize + '，' + cs.color + '）：' + text };
  ${CATCH_END_JS}`

// 在原本情境的名單上，替其中一台加上「額度讀不到」：電腦是這台（P）、手機是辦公室（Q）的 work@ 帳號；quota_ok_at 設成兩小時前
const lagged = () => new Date(Date.now() - 2 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
const withFail = (roster, account, node) => ({
  ...roster,
  accounts: roster.accounts.map(a => (a.account !== account ? a : { ...a, nodes: a.nodes.map(n => (n.node !== node ? n : { ...n, quota_fail: 'rate_limited', quota_ok_at: lagged() })) })),
})

const base = { signedIn: true }
const desktop = { ...base, devicesPage: true, roster: 'resets', localAcct: true, quotafail: 'desktop' }
const phone = { ...base, mnoself: 'android', quotafail: 'mobile' }
const DESKTOP_READY = '#app.win .dv-my .asn-acct'
const PHONE_READY = '#app.m .m-row-btn'

export default {
  key: 'quotafail',
  kind: '設備列額度讀不到說明檢查',
  source: probe => quotafailProbeSource(probe),
  scenarios: [
    { name: 'list-acct-quotafail', page: 'pages/list/list.html', state: desktop, ready: DESKTOP_READY, probe: { quotafail: 'desktop' } },
    { name: 'list-acct-quotafail-520', page: 'pages/list/list.html', width: 520, state: desktop, ready: DESKTOP_READY, probe: { quotafail: 'desktop' } },
    { name: 'm-acct-quotafail', page: 'pages/m/m.html', state: phone, ready: PHONE_READY, probe: { quotafail: 'mobile', open: '帳號' } },
    { name: 'm-acct-quotafail-360', page: 'pages/m/m.html', width: 360, state: phone, ready: PHONE_READY, probe: { quotafail: 'mobile', open: '帳號' } },
  ],
  table: (scenario, t) => {
    const k = scenario.state?.quotafail
    if (k === 'desktop') return { acct_roster: withFail(t.acct_roster, 'me@example.com', 'P') }
    if (k === 'mobile') return { android_acct_roster: withFail(t.android_acct_roster, 'work@example.com', 'Q') }
    return undefined
  },
}
