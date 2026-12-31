// 冒煙探測「對話視窗的提示橫幅」（probe.chatNotes，#2425 PR-2）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
// 已停止的夥伴：
//   - 內建通道的工作者（管理選單的「重開」能按）：warn 橫幅，右邊有「重開」鈕
//   - 一般視窗（「重開」不能按）：info 橫幅，沒有鈕，字寫「要恢復請在夥伴管理按重開」
// 「要重新登入」的橫幅沒有情境：介面狀態從來不會是 login-required（roster.statusOf 把不認得的狀態都當線上），
// 這條路在介面上走不到，要有情境得硬塞假狀態，不是真路徑，所以不做（見 PR 說明）。
import { OK_CATCH_END_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'

export const chatNotesProbeSource = mode => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  const want = ${JSON.stringify(mode)};
  const find = () => [...document.querySelectorAll('.conv-main .asn-note-banner')].find(vis) || null;
  let note = null;
  for (let i = 0; i < 80 && !note; i++) { note = find(); if (!note) await sleep(100) }
  if (!note) return { ok: false, why: '對話上方沒有提示橫幅' };
  const text = (note.textContent || '').replace(/\\s+/g, ' ');
  const btn = note.querySelector('button');
  if (want === 'offline') {
    if (!text.includes('目前離線，訊息會先留在 ASN，對方上線後才收得到')) return { ok: false, why: '離線橫幅字不對：' + text };
    if (!note.classList.contains('asn-note-info')) return { ok: false, why: '離線是資訊，要是 info 橫幅' };
    if (btn) return { ok: false, why: '離線橫幅不該有鈕' };
  } else if (!text.includes('已停止，現在不會處理寄來的信')) return { ok: false, why: '橫幅字不對：' + text };
  else if (want === 'restart') {
    if (!note.classList.contains('asn-note-warn')) return { ok: false, why: '能重開時要是 warn 橫幅' };
    if (!btn || (btn.textContent || '').trim() !== '重開') return { ok: false, why: 'warn 橫幅要有「重開」鈕' };
  } else {
    if (!note.classList.contains('asn-note-info')) return { ok: false, why: '不能重開時要是 info 橫幅' };
    if (btn) return { ok: false, why: 'info 橫幅不該有鈕' };
    if (!text.includes('夥伴管理按「重開」')) return { ok: false, why: '沒寫怎麼恢復：' + text };
  }
  if (document.querySelector('.conv-main .warn')) return { ok: false, why: '舊的黃條還在' };
  ${OK_CATCH_END_JS}`

const members = mode => [{ id: 'P', agents: [{ name: 'demo', status: mode === 'offline' ? 'offline' : 'stopped', ...(mode === 'offline' ? { online: false } : {}), cwd_label: 'demo', ...(mode === 'restart' ? { engine: 'gemini' } : {}) }] }]

const desk = (name, bar, mode) => ({ name, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar, chatNote: mode }, ready: '#app.win .actionbar', probe: { chatNotes: mode }, shot: `${name}.png` })

export default {
  key: 'chatNotes',
  kind: '對話視窗提示橫幅檢查',
  source: probe => chatNotesProbeSource(probe.chatNotes),
  scenarios: [desk('list-chat-stopped-restart', 'acp', 'restart'), desk('list-chat-stopped-info', 'claude', 'info'), desk('list-chat-offline-note', 'claude', 'offline')],
  table: scenario => (scenario.state?.chatNote ? { relay_list: { members: members(scenario.state.chatNote) } } : undefined),
}
