// 看別台電腦上夥伴的畫面（#597 別台看畫面 PR 5）：只能看
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { REMOTE_LABEL, REMOTE_TEXT, askRemote, openTerm, remoteEntry, remoteXtermOptions, startError } from '../ui/lib/term-remote.mjs'
import { barSlots } from '../ui/lib/actionbar.mjs'
import { styleCss } from './helpers/ui-css.mjs'; import { jsSource } from './helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

test('守門：看別台畫面只能看，沒有打字、貼上、按鍵的路', () => {
  const src = read('../ui/lib/term-remote.mjs')
  for (const bad of ['onData', 'onKey', 'term_view_input', 'view_input', 'sendInput', 'paste', 'attachCustomKeyEventHandler', 'registerLinkProvider', 'WebLinksAddon']) {
    assert.ok(!src.includes(bad), `term-remote.mjs 不能有 ${bad}`)
  }
  assert.equal(remoteXtermOptions({ cols: 80, rows: 24 }).disableStdin, true, 'xterm 關掉輸入')
  assert.match(src, /openTerm\(Terminal, remoteXtermOptions\(/, '只用唯讀的設定建 xterm')
  const api = read('../ui/lib/tauri.mjs').split('export const remoteViewApi = {')[1].split('\n}')[0]
  assert.doesNotMatch(api, /input|send/, 'remoteViewApi 沒有送字的命令')
})

test('入口：別台電腦、不是離線、這台能發起才有', () => {
  const api = {}
  const f = { node: 'hom7a1', status: 'online' }
  assert.equal(remoteEntry({ api, friend: f, selfNode: 'wrk9b2', avail: true }), true)
  assert.equal(remoteEntry({ api, friend: f, selfNode: 'hom7a1', avail: true }), false, '本機的夥伴走本機看畫面')
  assert.equal(remoteEntry({ api, friend: { ...f, status: 'offline' }, selfNode: 'wrk9b2', avail: true }), false)
  assert.equal(remoteEntry({ api, friend: f, selfNode: 'wrk9b2', avail: false }), false)
  assert.equal(remoteEntry({ api, friend: f, selfNode: 'wrk9b2', avail: null }), false, '問不到當作不能')
  assert.equal(remoteEntry({ api: null, friend: f, selfNode: 'wrk9b2', avail: true }), false, '手機沒有')
})

test('問能不能看：只收 true／false，出錯回 null', async () => {
  assert.equal(await askRemote({ available: async () => true }, 'n'), true)
  assert.equal(await askRemote({ available: async () => 'yes' }, 'n'), null)
  assert.equal(await askRemote({ available: async () => { throw new Error('x') } }, 'n'), null)
  assert.equal(await askRemote(null, 'n'), null)
})

test('第 2 格和本機一樣寫「終端」（#1029）', () => {
  assert.equal(REMOTE_LABEL, '終端')
  const s = barSlots({ node: 'hom7a1', status: 'online', engine: 'claude' }, { term: true, termLabel: REMOTE_LABEL }).find(x => x.key === 'window')
  assert.equal(s.label, REMOTE_LABEL)
  assert.equal(s.term, true)
})

test('文字：按下去直接開始，不再說會確認本人（11-08 拿掉 Hello）；錯誤用 Rust 回的白話', () => {
  assert.equal(REMOTE_TEXT.pin, undefined, '沒有「會請你確認是本人」的說明')
  for (const f of ['../ui/lib/term-remote.mjs', '../ui/lib/term-remote-input.mjs', '../ui/lib/tauri.mjs']) {
    const src = read(f)
    for (const bad of ['確認是本人', 'Hello', 'PIN']) assert.ok(!src.includes(bad), `${f} 不能再寫「${bad}」`)
  }
  assert.match(read('../ui/lib/term-remote.mjs'), /v-if="barInline && \(phase === 'starting' \|\| phase === 'waiting'\)">\{\{ TEXT\.waiting \}\}/, '發起到收到第一幅之間只說「等那台電腦回應」')
  assert.equal(REMOTE_TEXT.watching, undefined, '#1865：沒有「正在看…（只能看）」那一條藍色狀態文字')
  assert.equal(startError(new Error('已取消，沒有完成')), '已取消，沒有完成')
  assert.equal(startError(''), REMOTE_TEXT.failed)
})

test('入口：只有本人帳號底下的設備才問電腦端', () => {
  const src = jsSource('ui/list.js')
  assert.match(src, /Object\.hasOwn\(remoteMine\.value, node\) \? remoteViewApi\.available\(node\) : false/)
  assert.match(src, /remoteViewApi: mineViewApi/)

})

test('看別台畫面：沒有返回鈕（只靠上排第 2 格切回訊息），關掉時照樣結束那次觀看', () => {
  const src = read('../ui/lib/term-remote.mjs')
  assert.ok(!src.includes('term-view-back') && !src.includes("emit('back')") && !src.includes("emits: ['back']"), '沒有返回鈕、沒有 back 事件')
  assert.ok(!src.includes("'回到訊息'"), '畫面裡沒有回到訊息按鈕')
  // 離開（第 2 格切回訊息 → v-if 卸載）時要結束觀看：不能因為拿掉按鈕就沒人叫 stop
  assert.match(src, /onBeforeUnmount\(\(\) => \{ alive = false; gen\+\+; stop\(\); cleanup\(\);/)
})

test('#1029 等畫面元素掛上去才建 xterm；元素不在就回 null，不丟「Terminal requires a parent element」', async () => {
  const made = []
  class Terminal {
    constructor(o) { this.o = o; made.push(this) }
    attachCustomWheelEventHandler(f) { this.wheel = f }
    open(el) { if (!el) throw new Error('Terminal requires a parent element.'); this.el = el }
  }
  const opts = remoteXtermOptions({ cols: 120, rows: 40 })
  // 元素晚一拍才掛上：等一下再建
  const host = { value: null }
  let ticks = 0
  const tick = async () => { ticks++; host.value = { isConnected: true } }
  const t = await openTerm(Terminal, opts, host, tick, () => true)
  assert.ok(t && t.el === host.value && ticks === 1, '等到元素才 open')
  assert.equal(t.wheel(), false, '滾輪照舊不交給 xterm')
  // 一直沒有元素：回 null，不建 xterm
  made.length = 0
  assert.equal(await openTerm(Terminal, opts, { value: null }, async () => {}, () => true), null)
  assert.equal(made.length, 0)
  // 元素已經拆掉（isConnected=false）也不建
  assert.equal(await openTerm(Terminal, opts, { value: { isConnected: false } }, async () => {}, () => true), null)
  // 這一格已經收掉：不建
  assert.equal(await openTerm(Terminal, opts, { value: { isConnected: true } }, async () => {}, () => false), null)
  assert.equal(made.length, 0)
})

test('#1029 開始後這一格被收掉或建不了 xterm：一定結束這次觀看（那台不會一直送到到期）', () => {
  for (const f of ['../ui/lib/term-remote.mjs', '../ui/lib/term-remote-input.mjs']) {
    const src = read(f)
    const view = f.endsWith('term-remote.mjs')
    // 看畫面那支（手機也用）改成序號：收掉或重新發起就作廢，發起回來時已作廢就 stop 那一次
    if (view) assert.match(src, /if \(!wanted\(\)\) \{ if \(r\?\.id\) void props\.api\.stop\(r\.id\)\.catch\(\(\) => \{\}\); return \}\s+id = r\.id/, `${f}：開始後先看這一次還算不算數`)
    // 打字那支（#1760）：current＝還在、沒被重新發起、active 還是 true；作廢的那一次回來就 stop 它
    else assert.match(src, /if \(!current\(\)\) \{ stopId\(r\?\.id\); return \}\s+id = r\.id/, `${f}：開始後先看這一次還算不算數`)
    // 打字那支建不了 xterm 時停「這一次的 r.id」，不用共用的 id（可能已是新一次的，#1760 一審）
    assert.match(src, view ? /if \(!term\) \{ stop\(\); if \(alive\) finish\(/ : /if \(!term\) \{ stopId\(r\.id\); if \(current\(\)\) finish\(/, `${f}：建不了 xterm 就結束`)
    assert.match(src, view ? /onBeforeUnmount\(\(\) => \{ alive = false; gen\+\+; stop\(\); cleanup\(\);/ : /onBeforeUnmount\(\(\) => \{ alive = false; stop\(\); cleanup\(\);/, `${f}：收掉時記下來`)
    assert.ok(!src.includes('term.open(host.value)'), `${f}：不再直接 open（元素可能不在）`)
  }
  const chat = jsSource('ui/lib/chatpane.mjs')
  assert.match(chat, /!\(r === null && remoteOn\.value\)\) remoteAvail\.value = r/, '正在看時一時問不到，不把這一格收掉')
})

test('#1029 收到的畫面直接是內容（拆 payload 在 lib/host.mjs，lib/tauri.mjs 的 listen 原樣轉交）：收到第一幅就算開始看，結束也收得到', async () => {
  // #1763 F3：拆 payload 從 tauri.mjs 搬到主機接縫 host.mjs；tauri.mjs 的 listen 只轉交，不再自己拆、也不准拆第二次
  const tauri = read('../ui/lib/tauri.mjs')
  const host = read('../ui/lib/host.mjs')
  assert.match(host, /listen: \(evt, fn\) => raw\.event\.listen\(evt, e => fn\(e\.payload\)\)/, 'host.listen 交給回呼的是 payload 本身')
  assert.match(tauri, /export const listen = \(evt, fn\) => H\(\)\.listen\(evt, fn\)/, 'tauri.mjs 的 listen 原樣轉交給 host（不再包一層）')
  for (const f of ['../ui/lib/term-remote.mjs', '../ui/lib/term-remote-input.mjs']) {
    const code = read(f).replace(/^\s*\/\/.*$/gm, '')
    assert.ok(!code.includes('.payload'), `${f} 不能再讀 .payload（每一幅都會被丟掉，畫面一直停在「等」）`)
    // 兩支都走事件中心（#2038 PR-6）：訂閱同步回傳取消函式，回呼的寫法一樣
    assert.match(code, /eventHub\.subscribe\(FRAME_EVENT, f => \{/)
    assert.match(code, /eventHub\.subscribe\(END_EVENT, e => \{ if \(e\?\.id === id\) finish\(e\.text \|\| ''\) \}/)
  }
})

test('#1029 被看的那台的紅條放在左右並排的區塊外面：只佔上方一條，不會被撐成整條高', () => {
  const html = read('../ui/list.html')
  const bar = html.indexOf('<div class="viewed-bar"'), shell = html.indexOf('<div class="shell"')
  assert.ok(bar > 0 && shell > 0 && bar < shell, '紅條在 .shell 前面（.win 是上下排的）')
  assert.match(styleCss(), /\.viewed-bar\{flex:none;/, '紅條不伸縮')
})

test('看別台時上方寫設備名稱，不是節點代號（「正在看「H」」）：先用名單上的設備名', () => {
  const chat = jsSource('ui/lib/chatpane.mjs')
  for (const tag of ['<remote-view ', '<remote-input ']) {
    const line = chat.split('\n').find(l => l.includes(tag))
    assert.ok(line && line.includes(`:machine="friend.device || friend.machine || friend.nodeName || ''"`), `${tag}先用 friend.device`)
  }
  assert.match(read('../ui/lib/core.mjs'), /optStr\('device', f\.device\)/, '名單上的設備名放在 friend.device')
})

test('電腦版狀態列：等待、正在看、打字（醒目）、快到期、結束的文字與等級', async () => {
  const { remoteBarState } = await import('../ui/lib/term-remote.mjs')
  const main = { waiting: '等', active: '正在看' }
  assert.deepEqual(remoteBarState({ phase: 'waiting', soon: false, note: '', warn: '', main, danger: false }), { text: '等', level: 'ask' })
  assert.deepEqual(remoteBarState({ phase: 'watching', soon: false, note: '', warn: '', main, danger: false }), { text: '正在看', level: 'info' })
  assert.equal(remoteBarState({ phase: 'watching', soon: false, note: '', warn: '', main, danger: true }).level, 'danger')
  const soon = remoteBarState({ phase: 'watching', soon: true, note: '', warn: '', main, danger: false })
  assert.equal(soon.level, 'warn')
  assert.ok(soon.text.startsWith('正在看 ') && soon.text.includes(REMOTE_TEXT.soon))
  // #1865：只看畫面時沒有狀態文字（active 空）→ 沒有藍條；快到期的提醒仍要出現
  const none = { waiting: '等', active: '' }
  assert.equal(remoteBarState({ phase: 'watching', soon: false, note: '', warn: '', main: none, danger: false }), null)
  assert.deepEqual(remoteBarState({ phase: 'watching', soon: true, note: '', warn: '', main: none, danger: false }), { text: REMOTE_TEXT.soon, level: 'warn' })
  assert.equal(remoteBarState({ phase: 'typing', soon: true, note: '', warn: '', main, danger: true }).level, 'danger')
  assert.deepEqual(remoteBarState({ phase: 'ended', soon: true, note: '被拒絕了', warn: '', main, danger: false }), { text: '被拒絕了', level: 'warn' })
  assert.equal(remoteBarState({ phase: 'ended', soon: false, note: '', warn: '', main, danger: false }), null)
  assert.deepEqual(remoteBarState({ phase: 'typing', soon: false, note: '', warn: '送不出去', main, danger: true }), { text: '送不出去', level: 'danger' })
})

test('狀態列與畫面上的固定句不含英文（給人看的字）', async () => {
  const { INPUT_TEXT, INPUT_LABEL } = await import('../ui/lib/term-remote-input.mjs')
  const sentences = []
  for (const T of [REMOTE_TEXT, INPUT_TEXT]) for (const v of Object.values(T)) sentences.push(typeof v === 'function' ? v('家用機', '小乙', 3) : v)
  sentences.push(REMOTE_LABEL, INPUT_LABEL)
  assert.ok(sentences.length > 12)
  for (const s of sentences) assert.ok(!/[A-Za-z]/.test(s), `固定句不該有英文：${s}`)
})

// #1699：等待或結束時，終端那一格直接寫原因與下一步，不整格黑
test('終端那一格的說明：等待寫「正在連到那台」（看畫面不用對方按允許）；結束寫原因與下一步；正在看不寫', async () => {
  const { remoteStateView, REMOTE_STATE_TEXT } = await import('../ui/lib/term-remote.mjs')
  for (const phase of ['starting', 'waiting']) {
    const v = remoteStateView({ phase })
    assert.equal(v.title, '正在連到那台……')
    assert.equal(v.hint, '連上後畫面就會出來。')
    assert.doesNotMatch(v.title + v.hint, /允許|同意/, '看畫面不需要對方按允許，不能寫成在等同意')
  }
  assert.equal(remoteStateView({ phase: 'watching' }), null, '有畫面了就不蓋')
  assert.equal(remoteStateView({}), null)
  const rejected = '那台沒有接受，可能是現在沒有這個夥伴的畫面，或是那台沒有允許別台看'
  const e = remoteStateView({ phase: 'ended', note: rejected })
  assert.equal(e.title, rejected, '被拒絕：寫 Rust 回的原因')
  assert.equal(e.hint, REMOTE_STATE_TEXT.endedHint)
  assert.match(e.hint, /再看一次/)
  assert.equal(remoteStateView({ phase: 'ended', note: '' }).title, REMOTE_TEXT.failed, '沒有原因也不留空白')
  assert.match(remoteStateView({ phase: 'ended', note: '已結束觀看（離開超過 5 分鐘）', restartInBar: true }).hint, /重新看/, '電腦版離開太久：按鈕在狀態列')
  // 畫面上的字不能出現內部代號
  for (const t of [REMOTE_STATE_TEXT.pendingTitle, REMOTE_STATE_TEXT.pendingHint, REMOTE_STATE_TEXT.endedHint, REMOTE_STATE_TEXT.restartHint]) assert.doesNotMatch(t, /rejected|phase|waiting|gone|undefined/i)
})

test('終端那一格的說明接進樣板：等待時疊在黑格上、結束時寫進原因；樣式有', () => {
  const src = read('../ui/lib/term-remote.mjs')
  assert.match(src, /<div class="term-remote-state" role="status" v-if="stateView && phase !== 'ended'">/)
  assert.match(src, /v-if="phase === 'ended'">\{\{ stateView\.title \}\}/, '結束時兩種版面都寫原因（以前電腦版是空的）')
  assert.match(styleCss(), /\.term-remote-state\{position:absolute;inset:0;/)
})
