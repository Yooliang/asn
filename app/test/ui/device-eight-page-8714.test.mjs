import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { deskMe, storeWithMe } from '../smoke/smoke-me.mjs'

const pid = c => 'p_' + c.repeat(20)
const member = (id, name, c, more = {}) => ({ id, name, platform: 'windows', agents: [{ name: `${name}的夥伴`, status: 'idle', engine: 'claude', partner_id: pid(c), cwd_label: 'x' }], ...more })
const members = [member('A1', '客廳', 'a'), member('B1', '書房', 'b'), member('W', '公司電腦', 'c', { asn: [{ window_name: 'w', version: '0.4.1', status: 'online' }] })]
const base = tableFor({ name: 'live', page: '', state: { signedIn: true } })
const readers = { grok: false, minimax: [], minimax_supported: true, status: {} }
const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table: {
  relay_list: { members }, relay_inbox: { messages: [] }, main_visible: true,
  store_load: storeWithMe(base, deskMe({ tabs: ['@setting'], setting: 'devices', extra: { tabDim: 'none', groupDim: 'device', groupPicked: true } })),
  auth_status: { signed_in: true, email: 'me@example.com' },
  cloud_agent_list: { nodes: [{ id: 'N1', name: '新雲端', last_seen_at: null, online: false }] },
  quota_readers_get: readers, quota_minimax_add: readers,
  site_releases: [{ version: '0.4.30', date: '2026-12-28', lines: ['x'], platforms: ['官網'] }], update_feed: { version: '0.4.30', linux: true },
  update_remote_status: { nodes: [{ id: 'W', update: null }] }, update_remote_request: null,
  tray_available: true, set_close_to_tray: null, set_frame: null, ui_scale_set: 100,
} })
const hooks = {}, calls = []
globalThis.__smokeAround.push((cmd, args, next) => (hooks[cmd] ? (calls.push([cmd, args]), hooks[cmd](args)) : next(cmd, args)))
const { openPanel } = await import('../../ui/pages/list/chat-open.mjs')
const fire = (el, type, more = {}) => el.dispatchEvent(Object.assign(new page.win.Event(type, { bubbles: true, cancelable: true }), more))
const panel = s => page.doc.querySelector(`.panel-set ${s}`)
const rows = () => [...page.doc.querySelectorAll('.dv-list .dv-row[data-dev]')]
const keys = () => rows().map(r => r.dataset.dev)
const rowOf = key => rows().find(r => r.dataset.dev === key)
const tick = async () => { for (let i = 0; i < 4; i++) { await new Promise(r => setImmediate(r)); await globalThis.Vue.nextTick() } }
const openDevice = async key => {
  await openPanel('setting', 'devices')
  await waitFor(() => rowOf(key), { what: '設備清單' })
  fire([...rowOf(key).querySelectorAll('button')].at(-1), 'click')
  await waitFor(() => panel('.dv-back'), { what: '設備詳情' })
}
const leaveDevice = async () => { fire(panel('.dv-back'), 'click'); await waitFor(() => rows().length, { what: '設備清單' }) }
const seg = label => [...page.doc.querySelectorAll('.asn-look-opt')].find(e => e.querySelector('.asn-look-opt-lab').textContent === label)
const picked = label => seg(label).querySelector('[aria-checked="true"], [aria-pressed="true"]').textContent.trim()
const held = () => { const list = []; return [() => new Promise((ok, no) => list.push({ ok, no })), list] }

test('#8714 設備拖到最下面（雲端代理那一列）放開，排在最後一台，不會跳到最上面；雲端代理那一列拖不動', async () => {
  await openPanel('setting', 'devices')
  await waitFor(() => rowOf('N1') && rows().length === 5, { what: '五台設備' })
  const [self, first] = keys()
  rows().forEach((r, i) => { r.getBoundingClientRect = () => ({ left: 0, right: 400, top: i * 40, bottom: i * 40 + 40, width: 400, height: 40 }) })
  const at = y => ({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 10, clientY: y })
  const grip = rowOf(first).querySelector('.dv-grip')
  const lastReal = keys().at(-2)
  fire(grip, 'pointerdown', at(60))
  fire(grip, 'pointermove', at(195))
  await tick()
  assert.ok(rowOf(lastReal).className.includes('drop-after'), '線畫在最後一台真的設備下面')
  assert.ok(!/drop-/.test(rowOf('N1').className))
  fire(grip, 'pointerup', at(195))
  await tick()
  assert.deepEqual([keys()[0], keys().at(-2), keys().at(-1)], [self, first, 'N1'])
  assert.ok(!rowOf('N1').querySelector('.dv-grip'))
})

test('#8714 加入 MiniMax 帳號：沒存成打的字留著、寫原因；等的時候不能再送；存好才收起來；離開就清掉金鑰', async () => {
  await openDevice(keys()[0])
  const form = () => panel('.dv-mm'), boxes = () => [...form().querySelectorAll('input')]
  const openForm = async () => { fire(panel('[data-reader="minimax"] button'), 'click'); await waitFor(form, { what: '輸入欄' }) }
  const type = async (mail, key) => { boxes().forEach((el, i) => { el.value = [mail, key][i]; fire(el, 'input') }); await tick() }
  const added = () => calls.filter(c => c[0] === 'quota_minimax_add')
  const [add, waits] = held()
  hooks.quota_minimax_add = add
  await openForm()
  await type('a@example.com', 'fake-key')
  fire(form(), 'submit')
  fire(form(), 'submit')
  await tick()
  assert.equal(added().length, 1, '連按兩下只送一次')
  assert.ok(form().querySelector('button').disabled)
  waits[0].no('金鑰存放區現在寫不進去')
  await waitFor(() => !form().querySelector('button').disabled, { what: '可以再送' })
  assert.deepEqual(boxes().map(b => b.value), ['a@example.com', 'fake-key'])
  assert.match(panel('.dv-qread').textContent, /沒有成功，請稍後再試/)
  fire(form(), 'submit')
  await tick()
  waits[1].ok(readers)
  await waitFor(() => !form(), { what: '收起輸入欄' })
  assert.match(panel('.dv-qread').textContent, /已加入/)
  await openForm()
  assert.deepEqual(boxes().map(b => b.value), ['', ''])
  await type('b@example.com', 'fake-key')
  await leaveDevice()
  await openDevice(keys()[0])
  assert.ok(!form())
  await openForm()
  assert.deepEqual(boxes().map(b => b.value), ['', ''], '離開那一頁，金鑰不留')
  await leaveDevice()
  assert.ok(!page.logged.some(l => l.includes('fake-key')))
})

test('#8714 在設備詳情按了更新，名單上同一台的鈕跟著變；再按不會再送；獨立設定視窗請它送也是同一份', async () => {
  let update = null
  hooks.update_remote_status = async () => ({ nodes: [{ id: 'W', update }] })
  hooks.update_remote_request = async () => { update = { state: 'pending' }; return null }
  const asked = () => calls.filter(c => c[0] === 'update_remote_request').length
  const head = () => page.doc.querySelector('.asn-upd')
  await waitFor(() => head()?.textContent === '更新', { what: '名單上的更新' })
  await openDevice('W')
  const button = () => [...page.doc.querySelectorAll('.panel-set .m-dv-devrow button')].find(b => /更新|重試/.test(b.textContent))
  await waitFor(() => button()?.textContent.trim() === '更新', { what: '詳情的更新' })
  fire(button(), 'click')
  await waitFor(() => head()?.textContent === '已送出更新要求', { what: '名單跟著變' })
  fire(head(), 'click')
  await page.emit('asn:cmd', { op: 'remote-update', node: 'W' })
  await tick()
  assert.deepEqual([asked(), button().disabled], [1, true])
  update = { state: 'failed', detail: '下載失敗' }
  await page.emit('asn:cmd', { op: 'remote-update-look' })
  await waitFor(() => button()?.textContent.trim() === '重試' && head().textContent === '更新失敗，重試', { what: '兩邊都寫失敗' })
  await page.emit('asn:cmd', { op: 'remote-update', node: 'W' })
  await waitFor(() => asked() === 2, { what: '請名單視窗送' })
  await leaveDevice()
})

for (const [name, cat, cmd, pick, shown] of [
  ['關閉視窗時', 'window', 'set_close_to_tray', { to: 'quit' }, () => panel('select').value],
  ['視窗外框', 'look', 'set_frame', { row: '視窗外框', to: 'Windows 原生' }, () => picked('視窗外框')],
  ['介面大小', 'look', 'ui_scale_set', { row: '介面大小', to: '125%' }, () => picked('介面大小')],
]) {
  test(`#8714 「${name}」沒設成功：選項回到原本的，原因寫在那一項旁邊；設成功就收掉`, async () => {
    await openPanel('setting', cat)
    await waitFor(() => (cat === 'window' ? panel('select') : seg(name)), { what: name })
    const was = shown()
    const choose = () => {
      if (!pick.row) { panel('select').value = pick.to; fire(panel('select'), 'change'); return }
      fire([...seg(pick.row).querySelectorAll('button')].find(b => b.textContent.trim() === pick.to), 'click')
    }
    hooks[cmd] = async () => { throw '系統沒有回應' }
    choose()
    const why = () => [...page.doc.querySelectorAll('.panel-set .asn-status.k-fail')].filter(e => e.textContent.includes('系統沒有回應'))
    await waitFor(() => why().length, { what: '原因' })
    assert.equal(why().length, 1)
    assert.ok(why()[0].closest('.asn-row, .asn-look-opt').textContent.includes(name))
    assert.equal(shown(), was)
    hooks[cmd] = async () => null
    choose()
    await waitFor(() => !why().length && shown() !== was, { what: '換成新的' })
    hooks[cmd] = async () => { throw '系統沒有回應' }
    if (pick.row) fire([...seg(pick.row).querySelectorAll('button')].find(b => b.textContent.trim() === was), 'click')
    else { panel('select').value = was; fire(panel('select'), 'change') }
    await waitFor(() => why().length, { what: '原因' })
    await openPanel('setting', 'about')
    await openPanel('setting', cat)
    await waitFor(() => (cat === 'window' ? panel('select') : seg(name)), { what: name })
    assert.equal(why().length, 0, '換頁回來就不再寫')
    delete hooks[cmd]
  })
}

test('#8714 介面大小連改兩次：先改的失敗不動到後改的；兩次都失敗回到最後設成功的', async () => {
  const [set, waits] = held()
  hooks.ui_scale_set = set
  await openPanel('setting', 'look')
  const on = () => picked('介面大小')
  const press = async to => { fire([...seg('介面大小').querySelectorAll('button')].find(b => b.textContent.trim() === to), 'click'); await tick() }
  const was = on()
  await press('110%')
  await press('150%')
  waits[0].no('慢')
  await tick()
  assert.equal(on(), '150%')
  assert.ok(!panel('.asn-look-opt .asn-status'), '還有後面那次在等，先不寫沒成功')
  waits[1].no('慢')
  await tick()
  assert.equal(on(), was)
})
