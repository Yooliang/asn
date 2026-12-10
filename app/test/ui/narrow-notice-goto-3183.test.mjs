import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createNarrowGoto } from '../../ui/lib/roster/narrow-goto.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { acctPage, guidePage } from '../../ui/lib/mobile/mobile-fourth.mjs'

const read = name => readFileSync(new URL(`../../ui/pages/list/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const chatOpen = read('chat-open.mjs')
const devicesVoice = read('use-devices-voice.mjs')

function fakeHistory() {
  const entries = [null]
  let index = 0
  const queue = []
  const h = {
    get state() { return entries[index] },
    onpop: () => {},
    pushState(state) { entries.splice(index + 1); entries.push(state); index++ },
    replaceState(state) { entries[index] = state },
    go(d) { queue.push(() => { index += d; h.onpop(entries[index]) }) },
    back() { h.go(-1) },
    async flush() { do { while (queue.length) queue.shift()(); await new Promise(r => setImmediate(r)) } while (queue.length) },
  }
  return h
}

function rig({ narrow = true, column = 'list', devices = [] } = {}) {
  const env = { column }
  const history = fakeHistory()
  const st = narrowFourthState()
  const setSt = { acctTab: 'accounts' }
  const calls = []
  const col = () => (narrow ? env.column : '')
  const back = createNarrowBack({ history, isNarrow: () => narrow, column: col, hasChat: () => true, showList: () => { env.column = 'list' }, showChat: () => { env.column = 'chat' } })
  const fourth = createNarrowFourth({ history, st, isNarrow: () => narrow, column: col, showList: () => { env.column = 'list' } })
  history.onpop = s => { back.onPop(s); fourth.onPop(s) }
  const goto = createNarrowGoto({
    column: col, back: () => back.back(), settled: () => back.whenSettled(), fourth, st, setSt,
    openWide: (kind, key) => calls.push(['wide', kind, key]), showNoticeTab: () => calls.push(['tab']), shown: async () => calls.push(['shown']),
    hasDevice: node => devices.includes(node),
  })
  const settle = async p => { await history.flush(); await p; await history.flush() }
  return { env, history, st, setSt, calls, back, fourth, goto, settle }
}

test('_3183_窄版查看設備走名單欄設備內頁_能退回通知頁_不開右邊窗格', async () => {
  const t = rig()
  await t.settle(t.goto.panel('setting', 'devices'))
  assert.deepEqual(t.calls, [])
  assert.equal(t.st.viewing, true)
  assert.deepEqual(t.st.fourth.page.kind, 'acct')
  assert.equal(t.setSt.acctTab, 'devices')
  t.fourth.back()
  await t.history.flush()
  assert.equal(t.st.viewing, false)
  assert.equal(t.st.fourth, null)
})

test('_3183_窄版停在右邊窗格時先回名單再開內頁', async () => {
  const t = rig()
  t.back.enter()
  assert.equal(t.env.column, 'chat')
  await t.settle(t.goto.panel('setting', 'devices'))
  assert.equal(t.env.column, 'list')
  assert.equal(t.st.viewing, true)
  assert.deepEqual(t.calls, [])
})

test('_3183_窄版的版本更新_進階頁_使用指引也走名單欄內頁', async () => {
  for (const [kind, key, page] of [['setting', 'update', { kind: 'setting', cat: 'update' }], ['setting', 'advanced:claude', { kind: 'setting', cat: 'advanced:claude' }], ['guide', 'bridge', guidePage()]]) {
    const t = rig()
    await t.settle(t.goto.panel(kind, key))
    assert.equal(t.st.viewing, true, key)
    assert.deepEqual(t.st.fourth.page, page, key)
    assert.deepEqual(t.calls, [], key)
  }
})

test('_3183_寬版照舊交給右邊窗格_參數原樣_內頁不動', async () => {
  const t = rig({ narrow: false })
  await t.goto.panel('setting', 'devices')
  await t.goto.panel('guide', 'bridge')
  assert.deepEqual(t.calls, [['wide', 'setting', 'devices'], ['wide', 'guide', 'bridge']])
  assert.equal(t.st.fourth, null)
})

test('_3183_窄版打開通知_切到通知分頁並回名單欄_收掉開著的內頁', async () => {
  const t = rig()
  await t.settle(t.goto.panel('setting', 'devices'))
  await t.settle(t.goto.noticeList())
  assert.deepEqual(t.calls, [['tab'], ['shown']])
  assert.equal(t.st.viewing, false)
  assert.equal(t.st.fourth, null)

  const c = rig()
  c.back.enter()
  await c.settle(c.goto.noticeList())
  assert.equal(c.env.column, 'list')
})

function wiring(column) {
  const pick = re => chatOpen.match(re)[0].replace(/^export /, '')
  const calls = []
  const run = new Function('narrowColumn', 'narrowGoto', 'openPanel', 'openChat', 'openNoticeRow', 'setRailTab', 'ui', 'noticeAll',
    `${pick(/^export const goNotice = .*$/m)}\n${pick(/^function openNoticeFromChat\(\) \{[\s\S]*?\n\}/m)}\nreturn { goNotice, openNoticeFromChat }`)(
    () => column,
    { panel: (...a) => calls.push(['goto', ...a]), noticeList: () => calls.push(['noticeList']) },
    (...a) => calls.push(['panel', ...a]), id => calls.push(['chat', id]), key => calls.push(['row', key]), key => calls.push(['tab', key]),
    { mode: 'merged' }, { value: [{ key: 'n1' }] },
  )
  return { ...run, calls }
}

test('_3183_接線_通知的去處與打開通知在窄版走名單欄', () => {
  const t = wiring('list')
  t.goNotice({ page: 'devices' })
  t.goNotice({ page: 'acct', node: 'Q' })
  t.goNotice({ page: 'chat', friendId: 'f1' })
  t.openNoticeFromChat()
  assert.deepEqual(t.calls, [['goto', 'setting', 'devices'], ['goto', 'setting', 'devices', 'Q'], ['chat', 'f1'], ['noticeList']])
  const w = wiring('')
  w.openNoticeFromChat()
  assert.deepEqual(w.calls, [['tab', 'notice'], ['row', 'n1']])
})

test('_3183_窄版去重新登入直接進那一台_返回先到設備列表再回通知頁', async () => {
  const t = rig({ devices: ['Q'] })
  await t.settle(t.goto.panel('setting', 'devices', 'Q'))
  assert.deepEqual(t.calls, [])
  assert.deepEqual(t.st.fourth.page, acctPage('Q'))
  assert.equal(t.setSt.acctTab, 'devices')
  t.fourth.back()
  await t.history.flush()
  assert.deepEqual(t.st.fourth.page, acctPage())
  t.fourth.back()
  await t.history.flush()
  assert.equal(t.st.viewing, false)
  assert.equal(t.st.fourth, null)
})

test('_3183_窄版停在對話或內頁開著時也能直接進那一台', async () => {
  const t = rig({ devices: ['Q', 'R'] })
  t.back.enter()
  await t.settle(t.goto.panel('setting', 'devices', 'Q'))
  assert.equal(t.env.column, 'list')
  assert.deepEqual(t.st.fourth.page, acctPage('Q'))
  await t.settle(t.goto.panel('setting', 'devices', 'R'))
  assert.deepEqual(t.st.fourth.page, acctPage('R'))
  t.fourth.back()
  await t.history.flush()
  assert.deepEqual(t.st.fourth.page, acctPage())
})

test('_3183_那一台不在清單裡就停在設備列表', async () => {
  const t = rig({ devices: ['Q'] })
  await t.settle(t.goto.panel('setting', 'devices', 'Z'))
  assert.deepEqual(t.st.fourth.page, acctPage())
  t.fourth.back()
  await t.history.flush()
  assert.equal(t.st.viewing, false)
})

test('_3183_寬版去重新登入照舊開設備頁_不帶哪一台', async () => {
  const t = rig({ narrow: false, devices: ['Q'] })
  await t.goto.panel('setting', 'devices', 'Q')
  assert.deepEqual(t.calls, [['wide', 'setting', 'devices']])
  assert.equal(t.st.fourth, null)
})

test('_3183_接線_引導卡安裝並登入走名單欄分流_清單由設備樹提供', async () => {
  const source = devicesVoice.match(/^ {4}async function guideAct\(row\) \{[\s\S]*?^ {4}\}/m)[0]
  const calls = []
  const act = new Function('guideMsg', 'GUIDE_VENDORS', 'agentInstall', 'narrowGoto', 'openPanel', `${source}\nreturn guideAct`)(
    { value: '' }, [{ key: 'claude' }], { ask: async () => calls.push(['ask']) },
    { panel: async (...a) => calls.push(['goto', ...a]) }, async (...a) => calls.push(['panel', ...a]),
  )
  await act({ key: 'claude', action: 'install' })
  assert.deepEqual(calls, [['ask'], ['goto', 'setting', 'devices']])
  assert.match(devicesVoice, /setDeviceShown\(node => visibleRows\(deviceTree\.value\)\.some\(d => d\.key === node\)\)/)
  assert.match(chatOpen, /hasDevice: node => deviceShownNow\(node\)/)
})
