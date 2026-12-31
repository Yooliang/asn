import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { Window } from 'happy-dom'
import { ROW_LINES, dimsToSave, loadDims, normalizeRowLine, rosterAtDefault, rosterPick, withTabDim } from '../../ui/lib/roster/dims.mjs'
import { SHORTCUTS, listenShortcuts } from '../../ui/lib/core/shortcuts.mjs'
import { ROW_LINE_TEXT, needsAccounts, rowLineOf } from '../../ui/lib/partner/row-line.mjs'
import { withRowLines, withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { ICONS } from '../../ui/lib/chat/line-icons.mjs'
import { ME_FIELDS_DESKTOP } from '../../ui/lib/core/storage-keys.mjs'
import { catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { AsnLookPanel, lookItems } from '../../ui/parts/look-panel.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const NOW = Date.parse('2026-12-29T02:00:00Z'), H = 3600_000
const iso = ms => new Date(ms).toISOString()
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const win = (name, left, reset, ago = 60_000) => ({ name, left_pct: left, resets_at: reset === null ? null : iso(NOW + reset), read_at: iso(NOW - ago), read_node: 'M1' })
const entry = (account, node, o = {}) => ({ vendor: 'claude', account, plan: 'max', nodes: [{ node, current: true }], windows: [win('five_hour', 80, 2 * H), win('weekly', 35, 5 * H)], ...o })
const rosterWith = (...accounts) => ({ now: iso(NOW), accounts })
const amy = { id: 'M1/p_1', node: 'M1', nick: '阿明', engine: 'claude', status: 'online', psm: '專案甲', statusText: '', statusAt: 0 }
const line = (mode, f = amy, o = {}) => rowLineOf(mode, f, { now: NOW, device: '家用機', ...o })

test('#8594 1 狀態／訊息：有回報狀態或最近說過話就顯示；都沒有時說一聲，不留空白', () => {
  assert.equal(line('words', amy, { words: { text: '報表好了', at: NOW - 1000 } }).text, '報表好了')
  assert.equal(line('words', { ...amy, statusText: '審 #1', statusAt: NOW - 500 }, { words: { text: '報表好了', at: NOW - 1000 } }).text, '審 #1')
  assert.deepEqual(line('words'), { icon: 'msg', text: ROW_LINE_TEXT.noWords, faded: true })
})

test('#8594 2 額度／到期：剩最少的那一種加它的重置時間；用完、讀不到、認不出帳號各自說清楚', () => {
  assert.deepEqual(line('quota', amy, { roster: rosterWith(entry('a@example.test', 'M1')) }), { icon: 'usage', text: '每週剩 35%・約 5 小時後重置', faded: false })
  const five = rosterWith(entry('a@example.test', 'M1', { windows: [win('five_hour', 12, 2 * H), win('weekly', 35, 5 * H)] }))
  assert.equal(line('quota', amy, { roster: five }).text, '5 小時剩 12%・約 2 小時後重置')
  const out = line('quota', amy, { roster: rosterWith(entry('a@example.test', 'M1', { windows: [win('five_hour', 0, 2 * H), win('weekly', 35, 5 * H)] })) })
  assert.match(out.text, /5 小時剩 0%.*5 小時額度約 2 小時後重置$/)
  const old = line('quota', amy, { roster: rosterWith(entry('a@example.test', 'M1', { windows: [win('weekly', 35, 5 * H, 40 * H)] })) })
  assert.equal(old.faded, true, '太久以前讀的數字變淡')
  assert.deepEqual(line('quota', amy, { roster: rosterWith(entry('a@example.test', 'M1', { windows: [] })) }).faded, true)
  for (const roster of [null, rosterWith(), rosterWith(entry('a@example.test', 'M2')), rosterWith(entry('a@example.test', 'M1'), entry('b@example.test', 'M1'))]) {
    assert.deepEqual(line('quota', amy, { roster }), { icon: 'usage', text: ROW_LINE_TEXT.noAccount, faded: true }, '不猜')
  }
  assert.equal(line('quota', amy, { roster: rosterWith(entry('a@example.test', 'M1', { nodes: [{ node: 'M1', current: true, sub_state: 'lapsed' }] })) }).text, '訂閱已失效')
})

test('#8594 3 廠牌／帳號、4 設備／目錄', () => {
  assert.equal(line('account', amy, { roster: rosterWith(entry('a@example.test', 'M1')) }).text, 'Claude・a@example.test')
  assert.deepEqual(line('account', { ...amy, engine: 'gemini' }, { roster: rosterWith(entry('a@example.test', 'M1')) }), { icon: 'accounts', text: `Gemini・${ROW_LINE_TEXT.noAccount}`, faded: true })
  assert.equal(line('place').text, '家用機・專案甲')
  assert.equal(line('place', { ...amy, psm: '' }).text, `家用機・${ROW_LINE_TEXT.noPlace}`)
  assert.equal(line('', amy), null)
  for (const l of ROW_LINES) assert.ok(ICONS[line(l.key, amy).icon], `${l.key} 的圖示畫得出來`)
  assert.deepEqual(ROW_LINES.map(l => needsAccounts(l.key)), [false, true, true, false])
})

test('#8594 按鍵表：1～4 各對一項，順序跟設定頁一樣，5 以後沒有登記，不重複', () => {
  assert.deepEqual(SHORTCUTS.map(s => [s.key, s.op, s.value]), ROW_LINES.map((l, i) => [String(i + 1), 'rowLine', l.key]))
  assert.equal(new Set(SHORTCUTS.map(s => s.key)).size, SHORTCUTS.length)
})

const page = html => {
  const w = new Window({ url: 'http://localhost/' })
  w.document.body.innerHTML = html
  const hits = []
  const off = listenShortcuts(w.document, (op, value) => hits.push([op, value]))
  const press = (key, el = w.document.body, o = {}) => {
    const e = new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...o })
    el.dispatchEvent(e)
    return e
  }
  return { w, hits, off, press, at: s => w.document.querySelector(s) }
}

test('#8594 不在打字區按 1～4 各切一項；其他數字、同時按著 Ctrl／Alt／Shift、按住不放都沒有反應', () => {
  const p = page('<ul><li><button id="row">阿明</button></li></ul>')
  for (const k of ['1', '2', '3', '4']) assert.equal(p.press(k, p.at('#row')).defaultPrevented, true)
  assert.deepEqual(p.hits.map(h => h[1]), ['words', 'quota', 'account', 'place'])
  p.hits.length = 0
  for (const k of ['0', '5', '6', '7', '8', '9', 'a', 'Escape', 'ArrowUp']) assert.equal(p.press(k).defaultPrevented, false, k)
  for (const o of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) p.press('1', p.w.document.body, o)
  assert.deepEqual(p.hits, [])
  p.off(); p.press('1')
  assert.deepEqual(p.hits, [])
})

test('#8594 焦點在輸入框、文字欄位、終端、對話框或選單裡：不切換，數字照常輸入', () => {
  const p = page('<input id="a"><textarea id="b"></textarea><select id="c"></select><div id="d" contenteditable="true"><b id="d2">字</b></div><div class="xterm"><textarea id="e"></textarea></div><div role="dialog" class="dlg"><button id="f">好</button></div><ul role="menu"><li><button id="g">項目</button></li></ul>')
  for (const id of ['a', 'b', 'c', 'd2', 'e', 'f', 'g']) assert.equal(p.press('1', p.at(`#${id}`)).defaultPrevented, false, id)
  assert.deepEqual(p.hits, [])
})

test('#8594 焦點停在輸入框但按鍵送到別處、或畫面上蓋著對話框：一樣不切換', () => {
  const p = page('<input id="a">')
  p.at('#a').focus()
  p.press('1')
  assert.deepEqual(p.hits, [])
  const q = page('<div role="dialog"><p>確認</p></div>')
  q.at('[role="dialog"]').getClientRects = () => [{}]
  q.press('2')
  assert.deepEqual(q.hits, [])
  q.at('[role="dialog"]').getClientRects = () => []
  q.press('2')
  assert.deepEqual(q.hits, [['rowLine', 'quota']], '藏起來的對話框不擋')
})

test('#8594 按鍵和設定頁改的是同一個值：存得下、重開還在、亂寫的當沒選過、還原預設清掉、換分頁依不洗掉', () => {
  let dims = loadDims({})
  assert.equal(normalizeRowLine(dims.rowLine), '')
  for (const s of SHORTCUTS) {
    dims = { ...dims, ...rosterPick(dims, s.op, s.value) }
    assert.equal(loadDims(JSON.parse(JSON.stringify(dimsToSave(dims)))).rowLine, s.value)
  }
  assert.equal(withTabDim(dims, 'engine').rowLine, 'place')
  assert.equal(rosterAtDefault(dims, ['rowLine']), false)
  assert.equal(dimsToSave({ ...dims, ...rosterPick(dims, 'rowLine', '') }).rowLine, '')
  assert.equal(loadDims({ rowLine: 'xx' }).rowLine, undefined)
  assert.ok(ME_FIELDS_DESKTOP.includes('rowLine'))
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /case 'rowLine': case 'groupDim':[^\n]*Object\.assign\(dims, rosterPick\(dims, op, value/)
  assert.match(list, /if \(!caps\.touchKeyboard\) listenShortcuts\(document, \(op, value\) => \{ void applySetting\(op, value\) \}\)/)
  assert.match(list, /rowLine: normalizeRowLine\(dims\.rowLine\)/)
})

test('#8594 設定「外觀」的名單區有「夥伴第二行」四個選項，電腦、手機、網頁都有；沒選過時一個都不亮', async () => {
  for (const [caps, custom, layout] of [[{ desktopWindow: true }, true, 'split'], [{}, false, 'stack']]) {
    const values = { skin: 'aero', tabDim: 'device', groupDim: 'status' }
    const m = mountComponent(AsnLookPanel, { items: lookItems(caps, custom), skin: 'aero', layout, values })
    try {
      const segs = [...m.find('.asn-segmented[aria-label="夥伴第二行"]').querySelectorAll('.asn-seg')]
      assert.deepEqual(segs.map(s => s.textContent), ['狀態／訊息', '額度／到期', '廠牌／帳號', '設備／目錄'])
      assert.equal(segs.some(s => s.getAttribute('aria-checked') === 'true'), false)
      await m.trigger(segs[1], 'click')
      assert.deepEqual(m.emitted('pick').at(-1)[0], { key: 'rowLine', value: 'quota' })
    } finally { m.unmount() }
  }
  const on = mountComponent(AsnLookPanel, { items: lookItems({}, false), skin: 'line', layout: 'stack', values: { skin: 'line', rowLine: 'account' } })
  try { assert.equal(on.find('.asn-segmented[aria-label="夥伴第二行"] .asn-seg[aria-checked="true"]').dataset.value, 'account') } finally { on.unmount() }
  const st = { skin: 'aero', frame: 'custom', mode: 'merged', tabDim: 'device', groupDim: 'status' }
  assert.match(catSummary('look', { ...st, rowLine: 'quota' }), /、夥伴第二行額度／到期$/)
  assert.doesNotMatch(catSummary('look', st), /第二行/)
})

const source = read('../../ui/pages/list/use-tabs-prefs.mjs')
const between = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a + from.length)
  assert.ok(a >= 0 && b > a, from)
  return source.slice(a, b)
}
const bob = { ...amy, id: 'M1/p_2', nick: '小波', psm: '專案乙', unread: 1 }
const room = { chatId: 'room:g1', name: '小組', count: 2, unread: 0, last: '好', at: NOW }
const groupsFor = (rowLine, { narrow = false } = {}) => {
  const env = {
    computed: fn => ({ get value() { return fn() } }), dims: { rowLine }, withRowLines, withPartnerLines: g => ({ old: g }), rowLineOf,
    isNarrow: () => narrow, ui: {}, win: {}, isDevice: { value: true }, lineNow: { value: NOW }, accountRoster: { value: rosterWith(entry('a@example.test', 'M1')) },
    friendsAct: { value: [amy, bob] }, nodeNames: { value: {} }, nodeLabelOf: () => () => '家用機', core: { viewOf: () => [] }, lastWordsAt: () => ({ text: '最後一句', at: NOW - 1000 }), lineOf: () => null,
    placedGroups: () => withUnreadGroup([{ key: 'M1', kind: 'device', items: [amy, { id: 'pending:1', pending: true, psm: '開啟中' }, { id: room.chatId, roomRow: room, psm: '好' }] }], [{ kind: 'friend', id: bob.id, at: NOW, friend: bob }], '', () => '最後一句'),
  }
  return new Function(...Object.keys(env), `${between('const friendById = ', 'const chatRows = ')}\n${between('const partnerGroups = ', 'const onlyLabel = ')}\nreturn partnerGroups.value`)(...Object.values(env))
}

test('#8594 選了之後所有夥伴列一起換，寬窄都一樣，只留一行；「未讀」那一組也跟著換；群組列與開啟中的列不動', () => {
  for (const narrow of [false, true]) {
    const rows = groupsFor('place', { narrow }).flatMap(g => g.items)
    const row = id => rows.find(r => r.id === id)
    assert.deepEqual([row(amy.id).psm, row(amy.id).line.text], ['', '家用機・專案甲'])
    assert.deepEqual([row(bob.id).psm, row(bob.id).line.text], ['', '家用機・專案乙'], '未讀那一組拿的是目錄，不是最後一句')
    assert.deepEqual([row('pending:1').psm, row('pending:1').line], ['開啟中', undefined])
    assert.deepEqual([row(room.chatId).psm, row(room.chatId).line], ['好', undefined])
    assert.equal(groupsFor('account', { narrow }).flatMap(g => g.items).find(r => r.id === amy.id).line.text, 'Claude・a@example.test')
  }
  assert.equal(groupsFor('').flatMap(g => g.items).find(r => r.id === amy.id).psm, '專案甲', '沒選過：寬版照舊')
  assert.ok(groupsFor('', { narrow: true }).old, '沒選過：窄版照舊多一行最後訊息')
  assert.equal(amy.psm, '專案甲')
  assert.match(source, /\{ \.\.\.x, line: rowLine\(x\.friend\) \}/)
  assert.match(source, /friend: f, line: rowLine\(f\) \}/)
})
