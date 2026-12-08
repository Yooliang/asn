// 冒煙探測「群組裡的系統告警」顯示檢查（probe.groupSystemAlert，#2449）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 群組讀取回一則 from_kind='system' 的告警（內文是後台模板組出來的「〔系統告警〕設備名：句子（程式、訊號、時間）」）：
// 畫面要顯示成置中的一行，沒有寄件人名字、沒有頭像、不是對話泡泡；同一個畫面的一般夥伴發言照舊有名字與頭像。
import { HSCROLL_WINDOW_GUARD_JS, OK_CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

// 內文的格式與 supabase/migrations/20261129200000_system_alert.sql 的 asn_relay_system_alert 組出來的一致
export const ALERT_TEXT = '〔系統告警〕測試機：自動發佈的常駐程式沒有心跳，已視為停止運作（程式：auto_publish.mjs；訊號：SIGTERM；時間：2026-11-29 10:00）'
export const GROUP_ALERT_MSGS = [
  { seq: 1, from: 'P~測試機', at: '2026-11-29T01:00:00Z', body: '大家早，今天的測試已經跑完了。', relation: 'other', from_kind: 'ai' },
  { seq: 2, from: 'P', at: '2026-11-29T02:00:00Z', body: ALERT_TEXT, relation: 'system', from_kind: 'system' },
]

export const groupSystemAlertProbeSource = ({ groupSystemAlert }) => `(async () => {
  try {
  const want = ${JSON.stringify(groupSystemAlert.text)};
  ${SLEEP_JS}
  const bare = e => e.textContent.trim().replace(/^[^　]*　/, '');   // 前面帶時間（#3093），用全形空格隔開
  const find = () => [...document.querySelectorAll('.msgs .sys')].filter(e => bare(e) === want);
  let hit = [];
  for (let i = 0; i < 80 && hit.length === 0; i++) { hit = find(); if (hit.length === 0) await sleep(100) }
  if (hit.length !== 1) return { ok: false, why: '群組裡找不到那一則系統告警（或出現了 ' + hit.length + ' 次）：' + [...document.querySelectorAll('.msgs .sys')].map(e => e.textContent.trim()).join(' | ') };
  const sys = hit[0];
  if (!bare(sys).startsWith('〔系統告警〕')) return { ok: false, why: '告警開頭不是〔系統告警〕：' + sys.textContent };
  if (bare(sys) === sys.textContent.trim()) return { ok: false, why: '告警前面沒有時間：' + sys.textContent };
  if (sys.closest('.msg')) return { ok: false, why: '告警不該放在一般訊息（有寄件人與頭像的那種）裡面' };
  if (sys.querySelector('.who, .m-av, .l-name, .dp')) return { ok: false, why: '告警裡不該有寄件人名字或頭像' };
  if (sys.classList.contains('nudge')) return { ok: false, why: '告警不該是「提醒」樣式（nudge）' };
  const msgs = sys.closest('.msgs');
  const normal = [...msgs.querySelectorAll('.msg')].find(m => m.textContent.includes('大家早'));
  if (!normal || !normal.textContent.includes('測試機')) return { ok: false, why: '同一個畫面裡的一般夥伴發言要有寄件人名字（拿來對照）' };
  // 置中：文字本身（不是整個框）的中心與對話區的中心差不多
  const range = document.createRange(); range.selectNodeContents(sys);
  const tr = range.getBoundingClientRect(), mr = msgs.getBoundingClientRect();
  if (Math.abs((tr.left + tr.right) / 2 - (mr.left + mr.right) / 2) > 24) return { ok: false, why: '告警沒有置中：文字中心 ' + Math.round((tr.left + tr.right) / 2) + '、對話區中心 ' + Math.round((mr.left + mr.right) / 2) };
  if (tr.left < mr.left - 1 || tr.right > mr.right + 1) return { ok: false, why: '告警超出對話區' };
  const sr = sys.getBoundingClientRect(), nr = normal.getBoundingClientRect();
  if (sr.top < nr.bottom - 1) return { ok: false, why: '告警應該排在前一則發言的後面' };
  ${HSCROLL_WINDOW_GUARD_JS}
  ${OK_CATCH_END_JS}`

const desk = (name, skin) => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, groupTab: true, groupAlert: true, ...(skin ? { skin } : {}) }, ready: '#app.win .actionbar', probe: { groupSystemAlert: { text: ALERT_TEXT } }, shot: `${name}.png` })

export default {
  key: 'groupSystemAlert',
  kind: '群組系統告警顯示檢查',
  source: probe => groupSystemAlertProbeSource(probe),
  scenarios: [desk('list-group-system-alert'), desk('list-group-system-alert-line', 'line')],
  table: scenario => (scenario.state?.groupAlert ? { relay_room_read: { messages: GROUP_ALERT_MSGS }, android_room_read: { messages: GROUP_ALERT_MSGS } } : undefined),
}
