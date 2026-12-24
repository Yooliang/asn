// #3113：App 內終端的複製（有選取時 Ctrl+C 複製、不送中斷；選取中暫停重畫）與送字失敗的原因寫進記錄
import test from 'node:test'
import assert from 'node:assert/strict'
import { rigHub } from '../helpers/rig-hub.mjs'

const hooks = { mounted: [], unmount: [] }
globalThis.Vue = {
  ref: v => ({ value: v }),
  computed: fn => ({ get value() { return fn() } }),
  watch: (s, cb, opts) => { const src = typeof s === 'function' ? s : () => s.value; const last = src(); if (opts?.immediate) cb(last) },
  nextTick: () => new Promise(r => setTimeout(r, 2)),
  onMounted: fn => hooks.mounted.push(fn),
  onBeforeUnmount: fn => hooks.unmount.push(fn),
}

/** 假 xterm：選取、按鍵處理、寫入。和 xterm 一樣，清掉選取會發 onSelectionChange */
class FakeTerm {
  constructor() { this.writes = []; this.resizes = []; this.sel = ''; this.handler = null; this.listeners = []; terms.push(this) }
  attachCustomWheelEventHandler() {}
  attachCustomKeyEventHandler(fn) { this.handler = fn }
  onSelectionChange(fn) { this.listeners.push(fn) }
  hasSelection() { return this.sel !== '' }
  getSelection() { return this.sel }
  select(text) { this.sel = text; for (const f of this.listeners) f() }
  clearSelection() { this.select('') }
  open() {}
  focus() {}
  onData() {}
  write(s) { this.writes.push(s) }
  resize(c, r) { this.resizes.push([c, r]) }
  dispose() {}
}
const terms = []
globalThis.Terminal = FakeTerm
globalThis.document ??= { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' }
const clip = []   // 元件走預設出口 navigator.clipboard.writeText
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async s => { clip.push(s) } } } })

const { copyFailedText, copyNoteInto, attachTermCopy, drawUnlessSelecting } = await import('../../ui/lib/term/term-copy.mjs')
const { TermView, createTermViewSession, termKeyHandler } = await import('../../ui/lib/term/term-view.mjs')
const { RemoteView, FRAME_EVENT } = await import('../../ui/lib/term/term-remote.mjs')
const { RemoteInput } = await import('../../ui/lib/term/term-remote-input.mjs')

const tick = (ms = 0) => new Promise(r => setTimeout(r, ms))
const until = async (fn, what) => { for (let i = 0; i < 300 && !fn(); i++) await tick(2); assert.ok(fn(), what) }
const key = (k, o = {}) => {
  const e = { type: 'keydown', key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false, prevented: false, ...o }
  e.preventDefault = () => { e.prevented = true }
  return e
}
const logs = async fn => {
  const got = [], orig = console.info
  console.info = (...a) => got.push(a.join(' '))
  try { await fn() } finally { console.info = orig }
  return got
}
function attached(o = {}) {
  const t = new FakeTerm(), copied = [], notes = []
  attachTermCopy(t, { base: termKeyHandler, write: async s => { copied.push(s) }, onNote: m => notes.push(m), ...o })
  return { t, copied, notes }
}

test('有選取時 Ctrl+C：複製、清掉選取、不送中斷', async () => {
  const { t, copied } = attached()
  t.select('一段字')
  const e = key('c', { ctrlKey: true })
  assert.equal(t.handler(e), false, 'xterm 不處理＝不送中斷')
  assert.equal(e.prevented, true, '瀏覽器自己的複製也擋掉，不複製兩次')
  await tick()
  assert.deepEqual(copied, ['一段字'])
  assert.equal(t.hasSelection(), false)
})

test('沒有選取時 Ctrl+C 照舊交給 xterm（送中斷），什麼都不複製', async () => {
  const { t, copied } = attached()
  const e = key('c', { ctrlKey: true })
  assert.equal(t.handler(e), true)
  assert.equal(e.prevented, false)
  await tick()
  assert.deepEqual(copied, [])
})

test('Ctrl+Shift+C、Ctrl+Insert 也能複製', async () => {
  for (const e of [key('C', { ctrlKey: true, shiftKey: true }), key('Insert', { ctrlKey: true })]) {
    const { t, copied } = attached()
    t.select('甲')
    assert.equal(t.handler(e), false, e.key)
    await tick()
    assert.deepEqual(copied, ['甲'], e.key)
  }
})

test('按住 Ctrl+C 不放：複製之後重複出來的那幾下不送中斷；放開再按才送', async () => {
  const { t } = attached()
  t.select('甲')
  t.handler(key('c', { ctrlKey: true }))
  await tick()
  assert.equal(t.hasSelection(), false, '前提：選取已清掉')
  assert.equal(t.handler(key('c', { ctrlKey: true, repeat: true })), false)
  assert.equal(t.handler(key('c', { ctrlKey: true })), true)
})

test('原本的按鍵處理照舊：貼上鍵還是交給瀏覽器、一般鍵交給 xterm', () => {
  const { t } = attached()
  t.select('甲')
  assert.equal(t.handler(key('v', { ctrlKey: true })), false)
  assert.equal(t.handler(key('a')), true)
  assert.equal(t.handler(key('c', { ctrlKey: true, altKey: true })), true, 'AltGr 組合不算')
})

test('複製失敗：畫面講白話、原文進記錄、選取留著可以再按', async () => {
  const { t, notes } = attached({ write: async () => { throw new Error('Document is not focused') } })
  const got = await logs(async () => {
    t.select('甲')
    await tick(); await tick()
    assert.deepEqual(notes, [copyFailedText()], '選到字就直接複製，失敗當場講')
    t.handler(key('c', { ctrlKey: true }))
    await tick(); await tick()
  })
  assert.deepEqual(notes, [copyFailedText(), copyFailedText()], '再按 Ctrl+C 會重試、再失敗再講一次')
  assert.equal(got.filter(l => l.startsWith('[ASN]') && l.includes('Document is not focused')).length, 2)
  assert.equal(t.hasSelection(), true)
})

test('#4010 選到字就直接複製，不用按快捷鍵；選取留著', async () => {
  const { t, copied } = attached()
  t.select('一段字')
  await tick(); await tick()
  assert.deepEqual(copied, ['一段字'])
  assert.equal(t.hasSelection(), true, '選取不被清掉，還能繼續拖大')
  t.select('一段字')
  await tick()
  assert.deepEqual(copied, ['一段字', '一段字'], '重選同一段照樣寫（剪貼簿可能已被別處改掉）')
  t.select('一段字再多一點')
  await tick(); await tick()
  assert.deepEqual(copied, ['一段字', '一段字', '一段字再多一點'], '拖大後複製的是最後選到的')
  t.clearSelection()
  await tick()
  assert.deepEqual(copied, ['一段字', '一段字', '一段字再多一點'], '取消選取不複製空字串')
  t.select('一段字再多一點')
  await tick(); await tick()
  assert.deepEqual(copied, ['一段字', '一段字', '一段字再多一點', '一段字再多一點'], '取消後重選同一段要再複製（剪貼簿可能已被別的程式改掉）')
})

test('#4010 選字直接複製後、別處複製過再按 Ctrl+C：照樣寫回這段、清掉選取、不送中斷', async () => {
  const { t, copied } = attached()
  t.select('甲')
  await tick(); await tick()
  assert.deepEqual(copied, ['甲'])
  const e = key('c', { ctrlKey: true })
  assert.equal(t.handler(e), false)
  await tick(); await tick()
  assert.deepEqual(copied, ['甲', '甲'], '別處複製過之後按 Ctrl+C 要把這段寫回剪貼簿')
  assert.equal(t.hasSelection(), false)
})

test('#4010 自動複製還在寫就按 Ctrl+C：等寫成功才清選取，寫失敗選取留著可重試', async () => {
  let settle, fail = true
  const copied = []
  const { t, notes } = attached({ write: s => new Promise((res, rej) => { settle = () => { if (fail) rej(new Error('Document is not focused')); else { copied.push(s); res() } } }) })
  t.select('甲')
  await tick()
  assert.equal(t.handler(key('c', { ctrlKey: true })), false)
  assert.equal(t.hasSelection(), true, '寫入還沒完成不能先清選取')
  await logs(async () => { settle(); await tick(); await tick() })
  assert.deepEqual(notes, [copyFailedText()])
  assert.equal(t.hasSelection(), true, '寫失敗選取還在，可以再按 Ctrl+C 重試')
  fail = false
  assert.equal(t.handler(key('c', { ctrlKey: true })), false)
  await tick(); settle(); await tick(); await tick()
  assert.deepEqual(copied, ['甲'], '重試寫的是同一段，不重複寫兩次')
  assert.equal(t.hasSelection(), false, '寫成功才清選取')
})

test('#4010 慢寫入時拖選：還沒開始寫的只寫最新一段，最後剪貼簿是最後選到的', async () => {
  const copied = [], settlers = []
  const { t } = attached({ write: s => new Promise(res => settlers.push(() => { copied.push(s); res() })) })
  t.select('第一段')
  await tick()
  t.select('第二段')
  t.select('第三段')
  await tick()
  assert.deepEqual(copied, [], '第一段還在寫，後面的不能搶先寫完蓋掉順序')
  settlers.shift()()
  await tick(); await tick()
  assert.equal(settlers.length, 1, '只補寫最新一段，第二段不依序補寫')
  settlers.shift()()
  await tick(); await tick()
  assert.deepEqual(copied, ['第一段', '第三段'], '最後寫進剪貼簿的是最後選到的')
})

test('選取中不重畫、只留最新一幅，取消選取後補畫一次', () => {
  const { t } = attached()
  const drawn = []
  t.select('甲')
  drawUnlessSelecting(t, () => drawn.push(1))
  drawUnlessSelecting(t, () => drawn.push(2))
  assert.deepEqual(drawn, [])
  t.select('甲乙')
  assert.deepEqual(drawn, [], '還在選')
  t.clearSelection()
  assert.deepEqual(drawn, [2])
  t.clearSelection()
  assert.deepEqual(drawn, [2], '只補一次')
})

const frame = (seq, text, m = {}) => ({ view_id: 7, seq, text, meta: { cols: 120, rows: 40, cursor_x: 0, cursor_y: 0, ...m } })
async function local(extra = {}) {
  const rh = rigHub(), t = new FakeTerm(), painted = []
  attachTermCopy(t, {})
  const s = createTermViewSession({
    hub: rh.hub, open: async () => 7, close: async () => {}, createTerm: async () => t,
    onPainted: f => painted.push(f.seq), ...extra,
  })
  await s.start()
  const push = async f => { rh.fire('term-view-frame', f); await s.flushed() }
  return { rh, t, s, push, painted }
}

test('本機畫面：選取中新的幅不寫進 xterm（大小也不改），取消後只補最新一幅', async () => {
  const { t, push, painted } = await local()
  await push(frame(1, '第一幅'))
  assert.equal(t.writes.length, 1, '前提：平常會畫')
  t.select('第一')
  await push(frame(2, '第二幅'))
  await push(frame(3, '第三幅', { cols: 80 }))
  assert.equal(t.writes.length, 1)
  assert.deepEqual(t.resizes, [])
  t.clearSelection()
  assert.equal(t.writes.length, 2)
  assert.ok(t.writes[1].includes('第三幅'))
  assert.deepEqual(t.resizes, [[80, 40]])
  assert.deepEqual(painted, [1, 3])
})

test('本機畫面：讀歷史的途中選了字，歷史不蓋掉畫面；回到最新會清掉選取並畫出來', async () => {
  let give
  const states = []
  const { t, s, push } = await local({ history: () => new Promise(r => { give = r }), onHistoryState: x => states.push(x) })
  await push(frame(1, '現在'))
  assert.equal(s.wantHistory(), true)
  await tick()
  t.select('現')
  give({ text: Array.from({ length: 60 }, (_, i) => 'h' + i).join('\r\n') + '\r\n', meta: { cols: 120, rows: 40 } })
  await tick(); await s.flushed()
  assert.equal(t.writes.length, 1, '歷史沒寫進去')
  assert.equal(s.frozen(), false)
  assert.equal(states.at(-1), 'live')
  await push(frame(2, '更新'))
  assert.equal(t.writes.length, 1)
  assert.equal(s.selecting(), true)
  s.backToBottom()
  assert.equal(s.selecting(), false)
  assert.ok(t.writes.at(-1).includes('更新'))
})

test('送字失敗的原因寫進記錄：後台事件那條路才在這裡記；指令丟錯連續失敗不洗版（呼叫出口自己記）', async () => {
  const errors = []
  const { rh, s } = await local({ sendInput: async () => { throw new Error('這個畫面已經關了') }, onInputError: e => errors.push(e) })
  const got = await logs(async () => {
    rh.fire('term-view-input-error', { view_id: 7, message: 'wezterm 回報：pane not found', lost_bytes: 12 })
    for (let i = 0; i < 500; i++) s.input('秘密內容')
    await s.inputFlushed()
    await s.sendText('另一段')
    await s.inputFlushed()
  })
  const lines = got.filter(l => l.startsWith('[ASN] 終端送字沒有送出'))
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes('pane not found') && lines[0].includes('12'))
  assert.ok(!got.join('\n').includes('秘密內容'), '打的字不記')
  assert.equal(errors.length, 502, '畫面照舊收到')
})

// 掛正式的本機元件（不只測 session）
async function mountLocal(tc, extra = {}) {
  globalThis.document.querySelectorAll ??= () => []
  const rh = rigHub(), sent = []
  const api = { open: async () => 7, close: async () => {}, input: async (_, d) => { sent.push(d) }, ...extra }
  hooks.mounted.length = 0; hooks.unmount.length = 0; terms.length = 0
  const st = TermView.setup({ api, eventHub: rh.hub, id: 't1', name: '', partnerId: '', active: true, keep: false }, { emit() {} })
  st.host.value = { isConnected: true, scrollTop: 0, scrollHeight: 0, clientHeight: 0, querySelector: () => null, addEventListener() {}, removeEventListener() {} }
  for (const f of hooks.mounted) f()
  const unmounts = [...hooks.unmount]
  tc.after(() => { for (const f of unmounts) f() })
  const push = (seq, text) => rh.fire('term-view-frame', frame(seq, text))
  await tick(10)
  push(1, '第一幅')
  await until(() => terms.length === 1 && terms[0].writes.length === 1, '前提：建好 xterm、平常會畫')
  const t = terms[0]
  return { st, t, push, sent }
}

test('本機畫面：有選取時從下方輸入框送出要清掉選取，畫面才不會停住', async tc => {
  const { st, t, push, sent } = await mountLocal(tc)
  t.select('第一')
  push(2, '第二幅')
  await tick(5)
  assert.equal(t.writes.length, 1, '前提：選取中不畫')
  st.sendLine('好')
  await until(() => sent.length >= 1, '字送出')
  assert.equal(t.hasSelection(), false)
  assert.ok(t.writes.at(-1).includes('第二幅'))
})

for (const truncated of [true, false]) {
  test(`往回看歷史${truncated ? '被截掉：畫面講一句、回到最新就收掉' : '沒被截掉：不講那句'}；記錄只記行數與是否截斷`, async tc => {
    const text = Array.from({ length: 60 }, (_, i) => '秘密歷史' + i).join('\r\n') + '\r\n'
    const { st } = await mountLocal(tc, { history: async (_, lines) => ({ text, lines, truncated, meta: { cols: 120, rows: 40, cursor_x: 0, cursor_y: 0 } }) })
    assert.ok(TermView.template.includes('style="background:#222" v-if="histCut && histTop" role="status">內容太多，只顯示最近的一部分</p>'), '那句不透明底、被截掉且在最上面才出現')
    assert.ok(TermView.template.includes('<p class="term-view-loading" v-if="histLoading" role="status">讀取更早的內容…</p>'), '讀取中那句樣式不動')
    const got = await logs(async () => {
      st.onPullUp({ deltaY: -100 })
      await until(() => st.behind.value, '前提：歷史載入、畫面凍結')
    })
    assert.equal(st.histCut.value, truncated)
    const lines = got.filter(l => l.startsWith('[ASN] 往回看讀到'))
    assert.deepEqual(lines, [`[ASN] 往回看讀到 20 行歷史，${truncated ? '太大、有截斷' : '沒有截斷'}`])
    assert.ok(!got.join('\n').includes('秘密歷史'), '內容不記')
    assert.equal(st.histTop.value, true, '載入後就停在最上面（沒有捲動事件也要知道）')
    Object.assign(st.host.value, { scrollHeight: 1000, clientHeight: 100, scrollTop: 300 })
    st.onScroll()
    assert.equal(st.histTop.value, false, '往下捲就收掉')
    st.host.value.scrollTop = 0
    st.onScroll()
    assert.equal(st.histTop.value, true, '捲回最上面又出現')
    st.jumpLatest()
    assert.equal(st.histCut.value, false)
  })
}

test('複製成功只清掉自己那句失敗提示，不蓋掉別的提示', () => {
  const box = { value: '' }, note = copyNoteInto(box)
  note(copyFailedText()); note('')
  assert.equal(box.value, '')
  box.value = '這段沒有送出'
  note('')
  assert.equal(box.value, '這段沒有送出')
})

test('別台打字：有選取時從畫面下方送出（輸入框、按鍵列、貼上走的 send）要清掉選取，畫面才不會停住', async tc => {
  const rh = rigHub(), sent = []
  const api = { start: async () => ({ id: 'r1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, send: async (_, d) => { sent.push(d) }, pause: async () => {} }
  hooks.mounted.length = 0; hooks.unmount.length = 0; terms.length = 0
  const st = RemoteInput.setup({ api, eventHub: rh.hub, node: 'H', name: '小乙', machine: '家用機', active: true, snap: null, barInline: true }, { emit() {} })
  st.host.value = { isConnected: true, addEventListener() {}, removeEventListener() {} }
  for (const f of hooks.mounted) f()
  const unmounts = [...hooks.unmount]
  tc.after(() => { for (const f of unmounts) f() })
  await until(() => terms.length === 1 && terms[0].handler, '建好 xterm')
  const t = terms[0]
  rh.fire(FRAME_EVENT, { id: 'r1', text: '第一幅', meta: { cols: 120, rows: 40 } })
  t.select('第一')
  rh.fire(FRAME_EVENT, { id: 'r1', text: '第二幅', meta: { cols: 120, rows: 40 } })
  assert.ok(!t.writes.at(-1).includes('第二幅'), '前提：選取中不畫')
  st.sendKey('\r')
  await until(() => sent.length === 1, '按鍵送出')
  assert.equal(t.hasSelection(), false)
  assert.ok(t.writes.at(-1).includes('第二幅'))
})

test('看別台重新看：清掉上一次留下的複製失敗提示', async tc => {
  const rh = rigHub()
  const api = { start: async () => ({ id: 'r1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, pause: async () => {} }
  hooks.mounted.length = 0; hooks.unmount.length = 0; terms.length = 0
  const st = RemoteView.setup({ api, eventHub: rh.hub, node: 'H', name: '小乙', machine: '家用機', active: true, snap: null, barInline: true }, { emit() {} })
  st.host.value = { isConnected: true, addEventListener() {}, removeEventListener() {} }
  for (const f of hooks.mounted) f()
  const unmounts = [...hooks.unmount]
  tc.after(() => { for (const f of unmounts) f() })
  await until(() => terms.length === 1 && terms[0].handler, '建好 xterm')
  st.copyWarn.value = copyFailedText()
  await st.again()
  assert.equal(st.copyWarn.value, '')
})

for (const [name, Comp] of [['看別台', RemoteView], ['別台打字', RemoteInput]]) {
  test(`${name}：Ctrl+C 複製，選取中不重畫、取消後補畫`, async tc => {
    const rh = rigHub()
    const api = { start: async () => ({ id: 'r1', expires_s: Math.floor(Date.now() / 1000) + 600 }), stop: async () => {}, send: async () => {}, pause: async () => {} }
    hooks.mounted.length = 0; hooks.unmount.length = 0; terms.length = 0
    const st = Comp.setup({ api, eventHub: rh.hub, node: 'H', name: '小乙', machine: '家用機', active: true, snap: null, barInline: true }, { emit() {} })
    st.host.value = { isConnected: true, addEventListener() {}, removeEventListener() {} }
    for (const f of hooks.mounted) f()
    const unmounts = [...hooks.unmount]
    tc.after(() => { for (const f of unmounts) f() })   // 失敗時也要卸載，不然到期計時器讓測試程序掛著
    await until(() => terms.length === 1 && terms[0].handler, '建好 xterm 並接上按鍵處理')
    const t = terms[0]
    rh.fire(FRAME_EVENT, { id: 'r1', text: '第一幅', meta: { cols: 120, rows: 40 } })
    const n = t.writes.length
    assert.ok(n >= 1, '前提：平常會畫')
    clip.splice(0)
    t.select('第一')
    rh.fire(FRAME_EVENT, { id: 'r1', text: '第二幅', meta: { cols: 120, rows: 40 } })
    assert.equal(t.writes.length, n)
    assert.equal(t.handler(key('c', { ctrlKey: true })), false)
    await until(() => t.writes.length === n + 1, '複製完清掉選取後補畫')
    assert.deepEqual(clip.splice(0), ['第一'])
    assert.ok(t.writes.at(-1).includes('第二幅'))
  })
}
