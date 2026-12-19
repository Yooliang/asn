import { OK_CATCH_END_JS, SLEEP_JS, pollJs } from '../smoke-probe-js.mjs'
import { storeWithMe } from '../smoke-me.mjs'

const ROWS = [{ id: '4', profile: 'grok', cwd: 'D:/work/demo', adopted: true, answer_unlocked: true, send_unlocked: true }]
const PROMPT = { title: '要執行這個指令嗎？', text: '1. Yes', options: [{ n: 1, label: '好' }] }
const LONG = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行：把這一段測試跑完再回報`).join('\n').slice(0, 1990)

export const tpConfirmProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${pollJs('waitFor', 80)}
  const core = globalThis.__TAURI__.core, orig = core.invoke;
  let waiting = true;
  core.invoke = async (cmd, args) => {
    if (cmd === 'term_list') return ${JSON.stringify(ROWS)};
    if (cmd === 'term_status') return waiting ? { state: 'waiting_user', prompt: ${JSON.stringify(PROMPT)} } : { state: 'idle' };
    if (cmd === 'term_read') return { lines: [] };
    return orig(cmd, args);
  };
  const plus = await waitFor(() => document.querySelector('.plus-btn[aria-label*="終端等你回答"]'));
  if (!plus) return { ok: false, why: '「＋」沒有顯示有終端等你回答' };
  plus.click();
  const entry = await waitFor(() => document.querySelector('.launch-picker .menu-warn'));
  if (!entry) return { ok: false, why: '選單裡沒有等你回答的終端' };
  entry.click();
  if (!await waitFor(() => document.querySelector('.tp-compose'))) return { ok: false, why: '終端分頁沒有打開' };
  waiting = false;
  const area = await waitFor(() => document.querySelector('.tp-compose textarea'));
  if (!area) return { ok: false, why: '送字框沒有出現' };
  area.value = ${JSON.stringify(LONG)};
  area.dispatchEvent(new Event('input', { bubbles: true }));
  const send = await waitFor(() => [...document.querySelectorAll('.tp-compose button')].find(b => b.textContent.trim() === '送出' && !b.disabled));
  if (!send) return { ok: false, why: '「送出」沒有變成可以按' };
  send.click();
  const box = await waitFor(() => document.querySelector('.asn-pane-box--confirm'));
  if (!box) return { ok: false, why: '確認列沒有出現' };
  await sleep(200);
  const buttons = [...box.querySelectorAll('button')];
  if (buttons.length !== 3) return { ok: false, why: '確認列應該有三顆鈕，實際 ' + buttons.length };
  for (const b of buttons) {
    const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (r.bottom > innerHeight || !(hit === b || b.contains(hit))) return { ok: false, why: '「' + b.textContent.trim() + '」按不到：y ' + Math.round(r.top) + '-' + Math.round(r.bottom) + '，視窗高 ' + innerHeight };
  }
  ${OK_CATCH_END_JS}`

export default {
  key: 'tpConfirm',
  kind: '終端分頁確認列按得到檢查',
  source: () => tpConfirmProbeSource(),
  scenarios: [
    { name: 'list-tp-confirm-short', page: 'pages/list/list.html', width: 900, height: 420, state: { signedIn: true, tpConfirm: true }, ready: '#app.win .plus-btn', probe: { tpConfirm: true }, shot: 'list-tp-confirm-short.png' },
  ],
  table: (scenario, table) => (scenario.state?.tpConfirm ? { store_load: storeWithMe(table, { winMode: 'merged' }) } : undefined),
}
