import { BUDDY_ROW_OF_JS, CATCH_END_JS, R_JS, SLEEP_JS, VIS_STRICT_JS } from '../smoke-probe-js.mjs'
import { fid } from '../smoke-codes.mjs'
import { deskMe, storeWithMe } from '../smoke-me.mjs'
import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { normalWin, testMachine } from '../smoke-roster.mjs'

export const waitHandWidthProbeSource = skin => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_STRICT_JS}
  ${R_JS}
  ${BUDDY_ROW_OF_JS}
  const line = ${JSON.stringify(skin === 'line')};
  const bad = why => ({ ok: false, why });
  const until = async (fn, n = 80) => { for (let i = 0; i < n; i++) { const v = fn(); if (v) return v; await sleep(100) } return null };
  const ready = name => () => { const r = rowOf(name); return r && r.querySelector('.asn-waithand') ? r : null };
  const bare = await until(ready('demo')), full = await until(() => { const r = ready('test')(); return r && r.querySelector('.unread') ? r : null });
  if (!bare) return bad('沒有往來的「demo」在等你選擇，卻沒有出現黃色手');
  if (!full) return bad('有未讀的「test」在等你選擇，卻沒有同時出現黃色手與未讀數');
  if (bare.querySelector('.l-time, .unread')) return bad('「demo」不該有時間或未讀數');
  if (!!full.querySelector('.l-time') !== line) return bad('只有清新外觀的名單列要有時間');
  const copyOf = drop => { const li = full.closest('li').cloneNode(true); li.querySelector(drop)?.remove(); full.closest('ul').appendChild(li); return li.querySelector('.buddy') };
  const rows = { 都沒有: bare, 都有: full, ...(line ? { 只有時間: copyOf('.unread'), 只有未讀: copyOf('.l-time') } : {}) };
  const size = {};
  for (const [what, row] of Object.entries(rows)) {
    const box = R(row), hand = R(row.querySelector('.asn-waithand')), text = R(row.querySelector('.b-text')), nick = row.querySelector('.b-nick');
    size[what] = { gap: box.right - hand.right, text: text.width };
    const at = '「' + what + '」那一列：';
    if (hand.right > box.right || text.right > hand.left + 0.5) return bad(at + '黃色手超出這一列，或蓋到名字');
    for (const side of row.querySelectorAll('.l-time, .unread')) {
      const s = R(side), a = line ? hand : s, b = line ? s : hand;
      if (a.right > b.left + 0.5) return bad(at + '黃色手和時間、未讀數疊在一起');
    }
    if (what === '都沒有' && nick.scrollWidth > nick.clientWidth) return bad(at + '名字被截短，要 ' + nick.scrollWidth + '、只有 ' + nick.clientWidth);
  }
  const pad = parseFloat(getComputedStyle(bare).paddingRight), edge = pad + parseFloat(getComputedStyle(bare).borderRightWidth);
  if (Math.abs(size.都沒有.gap - edge) > 1) return bad('沒有時間也沒有未讀數，黃色手右邊卻空了 ' + Math.round(size.都沒有.gap) + 'px');
  if (line) for (const what of ['只有時間', '只有未讀', '都有']) {
    if (Math.abs(size[what].gap - edge - 58) > 1) return bad('「' + what + '」那一列，黃色手右邊要留 58px 給時間與未讀數，實際 ' + Math.round(size[what].gap - edge) + 'px');
    if (Math.abs(size.都沒有.text - size[what].text - 58) > 1) return bad('「都沒有」那一列的名字要比「' + what + '」多 58px，實際 ' + Math.round(size.都沒有.text) + '、' + Math.round(size[what].text));
  }
  return { ok: true, why: Object.entries(size).map(([k, v]) => k + ' 右邊空 ' + Math.round(v.gap) + '、名字區 ' + Math.round(v.text)).join('；') };
  ${CATCH_END_JS}`

const asking = name => ({ name, status: 'waiting', detail: '等你回答', engine: 'claude', cwd_label: 'demo' })
const members = testMachine([asking('demo'), asking('test'), normalWin()])
const me = deskMe({ tabs: [fid('P', 'normal-win')] })
const mail = () => ({ id: '00000000-0000-4000-8000-000000007181', from_node: 'P', from_agent: 'test', body: '做好了', trust: 'member', to_agent: '測試機', created_at: new Date(Date.now() - 60_000).toISOString() })

export default {
  key: 'waitHandWidth',
  kind: '等你選擇的夥伴名字寬度檢查',
  source: probe => waitHandWidthProbeSource(probe.waitHandWidth),
  scenarios: [390, 900, 1100].flatMap(width => SKIN_PAIRS.map(([skin, label]) => ({
    name: `list-wait-hand-${width}-${label}`, page: 'pages/list/list.html', width, height: 640,
    state: { signedIn: true, waitHand: width < 600 ? 'list' : 'both', ...(skin ? { skin } : {}) }, ready: width < 600 ? '#app.win .buddy' : '#app.win .chat-area .compose-main', probe: { waitHandWidth: skin || 'aero' },
  }))),
  table: (scenario, t) => (scenario.state?.waitHand ? { ...(scenario.state.waitHand === 'both' ? { store_load: storeWithMe(t, me) } : {}), relay_list: { members }, relay_inbox: { messages: [mail()] }, show_toast: null, relay_ack: null, relay_read_sync: { marks: [] } } : undefined),
}
