import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LINK_CLOSE_REPLACED, LINK_DEFAULTS } from '../../ui/lib/link/link-core.mjs'
import { createLinkReplacedWatch, LINK_REPLACED_EVENT } from '../../ui/lib/link/link-replaced.mjs'
import { LINK_LATE_MS } from '../../ui/lib/web/web-link.mjs'
import { BELL_MAX_FAILURES, LINK_REPLACED_TEXT } from '../../ui/lib/web/web-bell.mjs'
import { makeLinkRetryApi } from '../../ui/lib/core/tauri.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { bindBanner } from '../../ui/lib/notice/banner-bind.mjs'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { bannerSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { linkWorld, settle } from '../helpers/web-link-rig.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const TOPIC = 'realtime:relay-bell-web'
const joinBell = bell => bell.push({ event: 'phx_reply', topic: TOPIC, payload: { status: 'ok' } })
const taken = s => { s.push({ v: 1, t: 'replaced' }); s.drop(LINK_CLOSE_REPLACED) }
const run = (name, fn) => test(name, async () => {
  const w = linkWorld()
  try {
    const tab = w.tab()
    await settle()
    await w.sockets[0].accept()
    await settle()
    joinBell(w.bells[0])
    await fn(w, tab)
  } finally { w.end() }
})
const killBell = async (w, tab) => {
  for (let i = 0; i < BELL_MAX_FAILURES; i += 1) { w.bells.at(-1).drop(1006); if (i < BELL_MAX_FAILURES - 1) tab.bellRetry(); await settle() }
}

run('#6939 網頁：連線被取代就在頂端橫幅給「重新連線」，按了立刻拿新憑證連回來、提示收掉，舊門鈴全程沒斷', async (w, tab) => {
  assert.equal(tab.notice, '')
  taken(w.sockets[0])
  await settle()
  assert.deepEqual([tab.notice, w.sockets.length], ['link_replaced', 1])
  w.bells[0].push({ event: 'broadcast', payload: { event: 'bell', payload: { kind: 'mail' } } })
  assert.deepEqual(tab.rings.at(-1), { kind: 'mail' })
  w.spread = 0.9
  tab.press()
  await settle()
  assert.deepEqual([tab.notice, w.sockets.length, w.issued.length, tab.time.now()], ['', 2, 2, 0])
  assert.equal(w.sockets[1].protocols[1], w.issued[1])
  assert.equal(await w.sockets[1].accept(), 204)
  await settle()
  assert.deepEqual([tab.services.link.state(), tab.notice, w.bells.length, w.bells[0].closed], ['connected', '', 1, false])
})

run('#6939 網頁：只收到關閉碼也算被取代，隔十分鐘才自己再連，不走一般的一秒重連', async (w, tab) => {
  w.sockets[0].drop(LINK_CLOSE_REPLACED)
  await settle()
  assert.equal(tab.notice, 'link_replaced')
  await tab.time.pass(LINK_DEFAULTS.replacedMs - 1)
  assert.deepEqual([w.sockets.length, tab.notice], [1, 'link_replaced'])
  await tab.time.pass(1)
  assert.deepEqual([w.sockets.length, tab.notice], [2, ''])
})

run('#6939 網頁：按了又馬上被取代，不再自己搶、不再提示，回到原本的十分鐘；那之後再被取代又可以按', async (w, tab) => {
  taken(w.sockets[0])
  tab.press()
  await settle()
  await w.sockets[1].accept()
  await settle()
  taken(w.sockets[1])
  await settle()
  assert.equal(tab.notice, '')
  await tab.time.pass(LINK_DEFAULTS.replacedMs - 1)
  assert.deepEqual([w.sockets.length, w.open().length, tab.notice], [2, 0, ''])
  await tab.time.pass(1)
  assert.equal(w.sockets.length, 3)
  await w.sockets[2].accept()
  await settle()
  taken(w.sockets[2])
  await settle()
  assert.equal(tab.notice, 'link_replaced')
})

run('#6939 網頁：按了重連、穩定一分鐘以上才又被取代，要再提示', async (w, tab) => {
  taken(w.sockets[0])
  tab.press()
  await settle()
  await w.sockets[1].accept()
  await settle()
  await tab.time.pass(61_000)
  taken(w.open().at(-1))
  await settle()
  assert.equal(tab.notice, 'link_replaced')
})

run('#6939 網頁：連著的時候叫重新連線，不斷線、不多拿憑證', async (w, tab) => {
  const n = w.issued.length
  tab.services.link.retry()
  await settle()
  assert.deepEqual([w.sockets.length, w.issued.length, w.open().length], [1, n, 1])
})

test('#6939 兩個瀏覽器用同一個節點：各按一次就各換手一次，之後一直安靜，不互踢', async () => {
  const w = linkWorld()
  const other = linkWorld()
  try {
    const [a, b] = [w.tab(), other.tab()]
    await settle()
    const all = []
    const connect = async world => {
      const s = world.sockets.at(-1)
      await s.accept()
      const old = all.filter(x => !x.closed && x !== s)
      all.push(s)
      for (const x of old) taken(x)
      await settle()
    }
    const quiet = async () => { for (const t of [a, b]) await t.time.pass(LINK_LATE_MS) }
    await connect(w)
    await connect(other)
    assert.deepEqual([a.notice, b.notice], ['link_replaced', ''])
    a.press()
    await settle()
    await connect(w)
    assert.deepEqual([a.notice, b.notice], ['', 'link_replaced'])
    b.press()
    await settle()
    await connect(other)
    await quiet()
    assert.deepEqual([w.sockets.length, other.sockets.length, a.notice, b.notice], [2, 2, '', ''])
    assert.deepEqual([w.open().length, other.open().length], [0, 1])
  } finally { w.end(); other.end() }
})

run('#6939 網頁：舊門鈴也不通時不說「照樣收得到」，改用原本那一則；門鈴恢復再換回來', async (w, tab) => {
  taken(w.sockets[0])
  await killBell(w, tab)
  assert.equal(tab.notice, 'web_bell_down')
  tab.services.bell.reconnect()
  await settle()
  joinBell(w.bells.at(-1))
  assert.equal(tab.notice, 'link_replaced')
})

run('#6939 網頁：補漏還沒回來就被取代，補漏晚到也不會把提示收掉', async (w, tab) => {
  const asked = w.calls.filter(a => a === 'resume').length
  w.sockets[0].push({ v: 1, t: 'msg', seq: 1_766_542_269, kind: 'mail' })
  w.sockets[0].push({ v: 1, t: 'replaced' })
  assert.deepEqual([tab.notice, w.sockets[0].closed], ['link_replaced', true])
  await settle()
  assert.deepEqual([w.calls.filter(a => a === 'resume').length, tab.notice], [asked + 1, 'link_replaced'])
})

test('#6939 網頁：旗標關著不連線也不提示', async () => {
  const w = linkWorld({ env: {} })
  try {
    const tab = w.tab()
    await settle()
    tab.services.link.retry()
    await tab.time.pass(LINK_DEFAULTS.replacedMs)
    assert.deepEqual([w.sockets.length, tab.notice], [0, ''])
  } finally { w.end() }
})

const shell = async ({ on = false, fail = false } = {}) => {
  const calls = []
  const logs = []
  let tell = null
  const api = makeLinkRetryApi(async cmd => { calls.push(cmd); if (cmd === 'link_replaced') return on; if (fail) throw new Error('relay 沒有啟動') })
  const link = createLinkReplacedWatch({ read: api.replaced, retry: api.retry, log: (...a) => logs.push(a.join(' ')) })
  const host = createBannerHost({ log: () => {} })
  registerSink('A', bannerSink(host))
  let redraw = () => {}
  bindBanner((_, cb) => { redraw = cb; cb() }, 'link_replaced', () => ({ on: link.st.show }), { onAction: () => void link.retry() })
  await link.start({ subscribe: (name, fn) => { assert.equal(name, LINK_REPLACED_EVENT); tell = fn } })
  redraw()
  return { calls, logs, host, link, tell: on => { tell({ on }); redraw() }, redraw }
}

test('#6939 電腦與手機：Rust 說被取代就用同一條頂端橫幅，按「重新連線」走 Rust 指令並收掉', async () => {
  const s = await shell()
  assert.deepEqual([s.host.current(), s.calls], [null, ['link_replaced']])
  s.tell(true)
  const now = s.host.current()
  assert.deepEqual([now.text, now.kind, now.action], [LINK_REPLACED_TEXT, 'warn', '重新連線'])
  s.host.act(now.key)
  await settle()
  s.redraw()
  assert.deepEqual([s.calls, s.host.current()], [['link_replaced', 'link_retry'], null])
  s.tell(true)
  s.tell(false)
  assert.equal(s.host.current(), null)
})

test('#6939 電腦與手機：畫面晚開也看得到目前的狀態；指令沒送出時提示留著並記一行', async () => {
  const s = await shell({ on: true, fail: true })
  s.host.act(s.host.current().key)
  await settle()
  s.redraw()
  assert.equal(s.host.current().text, LINK_REPLACED_TEXT)
  assert.ok(s.logs.some(l => l.includes('relay 沒有啟動')))
})

test('#6939 電腦與手機：讀狀態的回應比事件晚到，以事件為準', async () => {
  let done, tell
  const link = createLinkReplacedWatch({ read: () => new Promise(r => { done = r }), retry: async () => {}, log: () => {} })
  const started = link.start({ subscribe: (_, fn) => { tell = fn } })
  tell({ on: true })
  tell({ on: false })
  done(true)
  await started
  assert.equal(link.st.show, false)
})

test('#6939 提示沿用現有那條橫幅：位置、等級、優先序、按鈕都跟即時通知那兩則一樣，白話不夾行話', () => {
  const row = key => MESSAGES.find(r => r.key === key)
  const look = r => [r.place, r.level, r.priority, r.seconds, r.action]
  assert.deepEqual(look(row('link_replaced')), look(row('web_link_down')))
  assert.doesNotMatch(LINK_REPLACED_TEXT.replace('ASN', ''), /[A-Za-z]|門鈴|連線層|常駐|收不到/)
})

test('#6939 接線：兩支指令電腦與手機都登記，事件名前後端一致，名單頁綁同一條橫幅，網頁不走 Rust', () => {
  const lib = srcModule('lib.rs')
  const [, desktop, mobile] = lib.split('.invoke_handler(')
  for (const list of [desktop, mobile.split('.setup(')[0]]) for (const cmd of ['link_replaced', 'link_retry']) assert.match(list, new RegExp(`\\b${cmd},`))
  const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
  assert.match(read('src-tauri/src/mailroom/link_run.rs'), new RegExp(`REPLACED_EVENT: &str = "${LINK_REPLACED_EVENT}"`))
  assert.match(read('ui/pages/list/list.js'), /bindBanner\(watch, 'link_replaced', \(\) => \(\{ on: linkReplaced\.show \}\), \{ onAction: retryLink \}\)/)
  assert.match(read('ui/pages/list/core-roster.mjs'), /if \(!info\.shot && !isWeb\) void linkReplacedWatch\.start\(core\.hub\)/)
})
