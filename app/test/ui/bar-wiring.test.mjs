// 對話底部那一條接上 ChatPane 以後（開發紀律四之二）：真的掛載，驗各個來源經固定函式說話的結果——
// 先後（遠端打字送不出去的紅字 > 語音 > 其他）、5 秒自己消失、手機關掉額度列時的規矩、失敗留記錄、換夥伴清掉、條上沒有按鈕。
// 時間用換掉全域 setTimeout 的假時鐘（只收 5 秒那一種），不真的等；文字用真的夥伴名與檔名。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { setNote } from '../../ui/lib/voice/voice-note.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const NAME = 'asn阿藍'
const FAR = '2099-01-01T00:00:00Z'
const FILE = { id: '11111111-1111-4111-8111-111111111111', kind: 'file', name: '十二月電費單.pdf', mime: 'application/pdf', bytes: 120_000, expires_at: FAR }
const F = (o = {}) => ({ id: 'M1/p1', node: 'M1', agent: 'a', nick: NAME, engine: 'claude', status: 'idle', partnerId: 'p_' + 'a'.repeat(20), ...o })
const SAVED = 'D:\\work\\asn阿藍\\Downloads\\ASN\\十二月電費單.pdf'
const bar = m => m.find('.typing')
const barText = m => bar(m).textContent.replace(/\s+/g, ' ').trim()

// 假時鐘：條自己排的倒數（成功類預設 5 秒、失敗 6～12 秒）收進 pending，測試決定何時到期；夥伴操作自己的 4 秒不收
function fakeFive() {
  const real = { st: globalThis.setTimeout, ct: globalThis.clearTimeout }
  const pending = new Map(), armed = []; let seq = 0
  globalThis.setTimeout = (f, ms, ...a) => { if (ms > 4000 && ms <= 12000) { const id = `five-${++seq}`; pending.set(id, f); armed.push(ms); return id } return real.st(f, ms, ...a) }
  globalThis.clearTimeout = id => { if (typeof id === 'string' && pending.has(id)) pending.delete(id); else real.ct(id) }
  return { pending, armed, fire() { const fs = [...pending.values()]; pending.clear(); fs.forEach(f => f()) }, restore() { globalThis.setTimeout = real.st; globalThis.clearTimeout = real.ct } }
}

// 看別台畫面時，遠端狀態由子元件經 setRemoteBar 回報；用外殼元件拿到實例直接呼叫。
// 外殼不轉發 emit，留記錄的事件（bar-record）由外殼傳 onBarRecord 收進 records
let cp = null
const records = []
const Shell = { inheritAttrs: false, render() { return globalThis.Vue.h(ChatPane, { ...this.$attrs, onBarRecord: e => records.push(e), ref: el => { cp = el } }) } }
const mountShell = async propsFn => { records.length = 0; const m = mountComponent(Shell, propsFn); await settle(m); return m }
const fileLog = () => [{ k: 'them', text: '', t: 1, id: 'm1', photos: [FILE] }]
const clickSave = async m => { await m.trigger(m.find('.att .filecard'), 'click'); await settle(m) }

test('存檔成功：條上只寫結果「已儲存」、不寫存到哪（成功綠邊）、5 秒後恢復成額度列；條上沒有按鈕', async () => {
  const t = fakeFive()
  const m = await mountShell(V => V.reactive({ friend: F(), log: fileLog(), noBar: true, photoApi: { save: async () => SAVED, reveal: async () => {} } }))
  try {
    assert.ok(m.find('.typing .usage-bar'), '一開始是額度列')
    await clickSave(m)
    assert.equal(barText(m), '已儲存', '只寫結果，不寫存到哪（#2750：電腦的位置含家目錄名；位置由附件下面的「開啟資料夾」給）')
    assert.ok(!barText(m).includes('Users') && !barText(m).includes(FILE.name), '條上沒有路徑與檔名')
    assert.match(bar(m).className, /typing-op/); assert.match(bar(m).className, /is-done/)
    assertNoEl(bar(m), 'button', '條上沒有按鈕')
    assert.equal(t.pending.size, 1, '排了 5 秒')
    t.fire(); await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '5 秒後切回額度列')
    assert.equal(records.length, 0, '存檔成功不留記錄（擁有者 12-06 定案）；失敗仍留，見下一個測試')
  } finally { t.restore(); m.unmount() }
})

test('存檔失敗：紅邊；同時在對話尾端留記錄（bar-record，帶夥伴代號）；有額度列可回時照結果提示的秒數（6 秒起）切回去', async () => {
  const t = fakeFive()
  const m = await mountShell(V => V.reactive({ friend: F(), log: fileLog(), noBar: true, photoApi: { save: async () => { throw new Error('磁碟已滿，沒有存好') }, reveal: async () => {} } }))
  try {
    await clickSave(m)
    assert.match(barText(m), /磁碟已滿/)
    assert.match(bar(m).className, /is-failed/)
    assert.equal(records.length, 1, '失敗留記錄一次')
    assert.equal(records[0].friendId, 'M1/p1'); assert.equal(records[0].tone, 'fail'); assert.equal(records[0].key, 'save'); assert.match(records[0].text, /磁碟已滿/)
    assert.deepEqual(t.armed, [6000], '失敗的字短，排 6 秒（toastDuration）；成功才是 5 秒')
    t.fire(); await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '時間到切回額度列（話已經留在對話裡）')
  } finally { t.restore(); m.unmount() }
})

test('手機關掉額度列：成功 5 秒仍消失、條收起；失敗留著（蓋掉、撤回、離開這位夥伴才清）', async () => {
  const t = fakeFive()
  let ok = true
  let props
  const m = await mountShell(V => (props = V.reactive({ friend: F(), log: fileLog(), noBar: true, usageBar: false, photoApi: { save: async () => { if (ok) return SAVED; throw new Error('磁碟已滿，沒有存好') }, reveal: async () => {} } })))
  try {
    assert.match(bar(m).className, /usage-strip-off/, '閒著時整條不顯示')
    await clickSave(m)
    assert.equal(barText(m), '已儲存')
    t.fire(); await settle(m)
    assert.match(bar(m).className, /usage-strip-off/); assert.equal(barText(m), '', '成功 5 秒後條收起')
    assert.equal(records.length, 0, '同一個窗格先存成功：不留記錄')
    ok = false
    await clickSave(m)
    assert.match(barText(m), /磁碟已滿/)
    assert.equal(records.length, 1, '接著存失敗：只多這一筆，照留（成功不留、失敗留，兩邊都成立）')
    assert.equal(records[0].tone, 'fail'); assert.equal(records[0].key, 'save'); assert.match(records[0].text, /磁碟已滿/)
    assert.equal(t.pending.size, 0, '失敗不排自己消失的計時')
    props.friend = F({ id: 'M1/p2', partnerId: 'p_' + 'b'.repeat(20), nick: '小文' }); await settle(m)
    assert.equal(barText(m), '', '離開這位夥伴的對話才清')
    assert.match(bar(m).className, /usage-strip-off/)
  } finally { t.restore(); m.unmount() }
})

test('先後：遠端打字送不出去的紅字（90）蓋住語音提示（70）、語音提示蓋住其他遠端提示（60）；撤回後底下的露出來', async () => {
  const voice = V => V.reactive({ note: '', install: { needed: false, busy: false, text: '' }, mic: { phase: 'idle' }, tts: { error: '' } })
  // 打字送不出去的紅字：Rust 端回的白話（view_input.rs 的 TOO_FAST），經真的 sendError、remoteBarState 算出條上的狀態，不手寫
  const { remoteBarState } = await import('../../ui/lib/term/term-remote.mjs')
  const { sendError, INPUT_TEXT } = await import('../../ui/lib/term/term-remote-input.mjs')
  const SEND_FAIL = sendError(new Error('打太快了，這段沒有送出，請再試一次'))
  const sendFailState = remoteBarState({ phase: 'typing', soon: false, note: '', warn: SEND_FAIL, main: { waiting: INPUT_TEXT.waiting } })
  assert.deepEqual(sendFailState, { text: '打太快了，這段沒有送出，請再試一次', level: 'danger' })
  let vs
  const m = await mountShell(V => { vs = voice(V); return V.reactive({ friend: F(), log: [], noBar: true, voice: { state: vs, toggleMic: async () => {}, cancelMic: async () => {}, dismissInstall() {}, installStt: async () => {}, speak() {}, stopSpeak() {} } }) })
  try {
    cp.setRemoteBar('view', { level: 'warn', text: '看畫面的時間快到了' }); await settle(m)
    assert.equal(barText(m), '看畫面的時間快到了')
    setNote(vs, '通話中，不能同時用語音輸入。', true); await settle(m)
    assert.equal(barText(m), '通話中，不能同時用語音輸入。', '語音提示蓋住其他遠端提示')
    assert.match(bar(m).className, /is-failed/, '語音失敗用失敗的樣式')
    cp.setRemoteBar('input', sendFailState); await settle(m)
    assert.equal(barText(m), SEND_FAIL)
    assert.match(bar(m).className, /typing-danger/)
    assert.equal(cp.bar.list()[0].priority, 90, '送不出去的紅字是 remoteTyping 的 90')
    assertNoEl(bar(m), 'button', '打字送不出去的紅字旁沒有「結束打字」鈕')
    cp.setRemoteBar('input', null); await settle(m)
    assert.equal(barText(m), '通話中，不能同時用語音輸入。')
    setNote(vs, ''); await settle(m)
    assert.equal(barText(m), '看畫面的時間快到了')
    cp.setRemoteBar('view', null); await settle(m)
    assert.ok(m.find('.typing .usage-bar'))
    assert.equal(records.length, 1, '只有語音失敗留記錄一次；遠端提示不留')
    assert.deepEqual(records[0], { friendId: 'M1/p1', text: '通話中，不能同時用語音輸入。', tone: 'fail', key: 'voice' })
  } finally { m.unmount() }
})

test('等回信那一則只在條上顯示 3 秒，之後切回額度列；還在等也不會再冒出來', async () => {
  const real = { st: globalThis.setTimeout, ct: globalThis.clearTimeout }
  const pending = new Map(), armed = []; let seq = 0
  globalThis.setTimeout = (f, ms, ...a) => { if (ms === 3000) { const id = `three-${++seq}`; pending.set(id, f); armed.push(ms); return id } return real.st(f, ms, ...a) }
  globalThis.clearTimeout = id => { if (typeof id === 'string' && pending.has(id)) pending.delete(id); else real.ct(id) }
  const m = await mountShell(V => V.reactive({ friend: F({ waiting: true }), log: [], noBar: true }))
  try {
    assert.equal(barText(m), '✎ 已送出，等對方回信…')
    assert.deepEqual(armed, [3000], '排的是 3 秒，不是 5 秒、也不是不消失')
    const fs = [...pending.values()]; pending.clear(); fs.forEach(f => f()); await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '3 秒到就切回額度列')
    assert.equal(records.length, 0, '等回信不留記錄')
  } finally { globalThis.setTimeout = real.st; globalThis.clearTimeout = real.ct; m.unmount() }
})

test('換夥伴：前一位的訊息不殘留（記錄已寫進他自己的對話）', async () => {
  let props
  const m = await mountShell(V => (props = V.reactive({ friend: F({ waiting: true }), log: [], noBar: true })))
  try {
    assert.equal(barText(m), '✎ 已送出，等對方回信…')
    props.friend = F({ id: 'M1/p2', partnerId: 'p_' + 'b'.repeat(20), nick: '小文' }); await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '另一位夥伴沒有在等回信，不殘留')
    props.friend = F({ waiting: true }); await settle(m)
    assert.equal(barText(m), '✎ 已送出，等對方回信…', '換回來，那位還在等就再說一次')
  } finally { m.unmount() }
})

test('終端切換結束遠端打字與觀看（電腦：功能列的「終端」；手機：訊息／終端切換）：卸載遠端打字時通知那台結束', async () => {
  const stops = []
  const remoteViewApi = { available: async () => true, start: async () => ({ id: 'rv1', expires_s: 9999 }), stop: async id => { stops.push(['view', id]) }, pause: async () => {} }
  const remoteInputApi = { start: async () => ({ id: 'ri1', expires_s: 9999 }), stop: async id => { stops.push(['input', id]) }, send: async () => {}, pause: async () => {} }
  const hub = { subscribe: () => () => {}, readyFor: async () => {}, emit() {} }
  globalThis.Terminal = class { attachCustomWheelEventHandler() {} open() {} onData() {} write() {} dispose() {} }   // 假 xterm：真的載入器在測試環境載不到
  for (const phone of [false, true]) {
    stops.length = 0
    const m = await mountShell(V => V.reactive({ friend: F({ node: 'M2', device: '客廳電腦' }), log: [], selfNode: 'M1', noBar: phone, remoteViewApi, remoteInputApi, eventHub: hub, viewActive: phone ? true : null }))
    try {
      await settle(m)
      cp.remoteOn = true; await settle(m)
      cp.remoteTyping = true; await settle(m)
      assert.equal(cp.typingShown, true, (phone ? '手機' : '電腦') + '：進到打字')
      assertNoEl(m, '.typing button', '條上沒有按鈕')
      if (phone) cp.showMsgs(); else cp.toggleTerm()
      await settle(m)
      assert.equal(cp.typingShown, false, (phone ? '手機' : '電腦') + '：打字結束')
      assert.equal(cp.remoteShown, false, (phone ? '手機' : '電腦') + '：觀看也結束')
      assert.ok(stops.some(s => s[0] === 'input'), (phone ? '手機' : '電腦') + '：有通知那台結束打字')
    } finally { m.unmount() }
  }
  delete globalThis.Terminal
})

// ---- 其餘來源：真的掛載後，各來源的真實文字確實經固定函式上條（跳轉、拍照、朗讀） ----
test('跳轉：找不到原訊息時條上寫那一句（一般樣式）、沒傳秒數＝5 秒後切回額度列；短的一般訊息不留記錄', async () => {
  const t = fakeFive()
  const m = await mountShell(V => V.reactive({ friend: F(), log: [], noBar: true }))
  try {
    cp.jumpTo({ k: 'me', text: '收到', reply: { author: NAME, excerpt: '這句話已經不在記錄裡' } }, 0); await settle(m)
    assert.equal(barText(m), '找不到原訊息，可能在更早的紀錄。')
    assert.doesNotMatch(bar(m).className, /typing-op|typing-remote/, '一般訊息不掛特別的樣式')
    assert.deepEqual(t.armed, [5000], '沒傳秒數＝5 秒')
    t.fire(); await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '5 秒後切回額度列')
    assert.equal(records.length, 0, '短的一般訊息不留記錄')
  } finally { t.restore(); m.unmount() }
})

test('拍照：打不開相機（按下去很快回來、相機沒開過）才說：條上寫白話說明一句、不在對話紀錄再留一筆；沒有按鈕', async () => {
  const t = fakeFive()
  const m = await mountShell(V => V.reactive({ friend: F(), log: [], noBar: true, camera: true, phone: true }))
  try {
    cp.openCamera(); cp.cameraMissed(); await settle(m)
    assert.match(barText(m), /^打不開相機：請到手機的「設定 → 應用程式 → ASN → 權限」確認相機已允許/)
    assert.match(bar(m).className, /is-failed/)
    assertNoEl(bar(m), 'button')
    assert.equal(records.length, 0, '只說一次，不留記錄（#3449）')
    assert.equal(t.armed.length, 1); assert.ok(t.armed[0] >= 6000, '失敗用結果提示的秒數（6 秒起）')
  } finally { t.restore(); m.unmount() }
})

test('拍照：本人取消什麼都不說（相機開過又沒照片回來、選檔欄位說取消都一樣），條上不跳紅字、不留記錄', async () => {
  const m = await mountShell(V => V.reactive({ friend: F(), log: [], noBar: true, camera: true, phone: true }))
  try {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    cp.openCamera(); document.dispatchEvent(new Event('visibilitychange'))
    delete document.visibilityState
    cp.cameraCancelled(); await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '取消後回到額度列，沒有警告')
    assert.equal(records.length, 0, '取消不留記錄')
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    cp.openCamera(); document.dispatchEvent(new Event('visibilitychange'))
    delete document.visibilityState
    cp.cameraMissed(); await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '相機開過、等不到照片也當本人取消，不跳紅字')
    assert.equal(records.length, 0)
  } finally { delete document.visibilityState; m.unmount() }
})

test('念出：手機念不出來的說明走同一個語音來源（失敗樣式、留記錄）；說明清掉就撤回', async () => {
  let spk
  const m = await mountShell(V => { spk = V.reactive({ state: { tts: { key: '', phase: 'idle', error: '' } } }); return V.reactive({ friend: F(), log: [], noBar: true, speakApi: spk }) })
  try {
    assert.ok(m.find('.typing .usage-bar'))
    spk.state.tts.error = '這支手機沒有可用的中文語音，念不出來。'; await settle(m)
    assert.equal(barText(m), '這支手機沒有可用的中文語音，念不出來。')
    assert.match(bar(m).className, /is-failed/)
    assert.equal(records.length, 1); assert.equal(records[0].key, 'voice')
    spk.state.tts.error = ''; await settle(m)
    assert.ok(m.find('.typing .usage-bar'), '來源撤回後回到額度列')
  } finally { m.unmount() }
})

// ---- 審查後補的行為：語音只寫進看得到的那位、跳轉不留記錄、事件中途換夥伴、遠端打字的固定頭尾 ----
const MIC_FAIL = '麥克風沒有授權。請到 Windows「設定」開啟麥克風權限，再按一次麥克風。'
// 電腦：每個開著的分頁都掛著一個 ChatPane（只是藏起來），傳進去的 props.voice 是整個程式共用的同一份；這裡掛兩個窗格共用同一個 voice
const VOICE_API = { toggleMic: async () => {}, cancelMic: async () => {}, dismissInstall() {}, installStt: async () => {}, speak() {}, stopSpeak() {} }
const Pair = { inheritAttrs: false, props: ['a', 'b'], render() { const h = globalThis.Vue.h; return h('div', [h(ChatPane, { ...this.a, onBarRecord: e => records.push(e) }), h(ChatPane, { ...this.b, onBarRecord: e => records.push(e) })]) } }

test('語音失敗只寫進看得到的那個窗格：兩個窗格共用同一個 voice，只有 active 那位的對話多一筆記錄，不是每位夥伴各一筆', async () => {
  let vs, a, b
  records.length = 0
  const m = mountComponent(Pair, V => {
    vs = V.reactive({ note: '', install: { needed: false, busy: false, text: '' }, mic: { phase: 'idle' }, tts: { error: '', key: '', phase: 'idle' } })
    const voice = { ...VOICE_API, state: vs }
    a = V.reactive({ friend: F(), log: [], noBar: true, voice, active: true })
    b = V.reactive({ friend: F({ id: 'M1/p2', partnerId: 'p_' + 'b'.repeat(20), nick: '小文' }), log: [], noBar: true, voice, active: false })
    return { a, b }
  })
  const bars = () => m.findAll('.typing').map(x => x.textContent.replace(/\s+/g, ' ').trim())
  try {
    await settle(m)
    setNote(vs, MIC_FAIL, true); await settle(m)
    assert.deepEqual(records, [{ friendId: 'M1/p1', text: MIC_FAIL, tone: 'fail', key: 'voice' }], '只有看得到的那位（M1/p1）多一筆，沒有寫進 M1/p2')
    assert.equal(bars()[0], MIC_FAIL, '看得到的窗格條上有失敗說明')
    assert.notEqual(bars()[1], MIC_FAIL, '藏起來的窗格條上沒有')
    // 換成 M1/p2 的分頁：同一句還掛在共用的 voice 上，條上照樣看得到，但那不是在 M1/p2 發生的事，不再補寫一筆
    a.active = false; b.active = true; await settle(m)
    assert.equal(bars()[1], MIC_FAIL, '換過來之後條上看得到')
    assert.equal(records.length, 1, '同一句不會因為切分頁又寫進另一位的對話')
    // 之後在 M1/p2 發生的新失敗，才寫進 M1/p2
    setNote(vs, ''); await settle(m)
    setNote(vs, '通話中，不能同時用語音輸入。', true); await settle(m)
    assert.deepEqual(records.slice(1), [{ friendId: 'M1/p2', text: '通話中，不能同時用語音輸入。', tone: 'fail', key: 'voice' }])
    // 算不算失敗看來源給的，不看字（#2771）
    setNote(vs, ''); await settle(m)
    setNote(vs, '錄音太長（上限 60 秒）', true); await settle(m)
    assert.deepEqual(records.slice(2), [{ friendId: 'M1/p2', text: '錄音太長（上限 60 秒）', tone: 'fail', key: 'voice' }])
  } finally { m.unmount() }
})

test('朗讀失敗（props.voice 的 tts.error）同樣只寫進看得到的窗格', async () => {
  let vs, a
  records.length = 0
  const m = mountComponent(Pair, V => {
    vs = V.reactive({ note: '', install: { needed: false, busy: false, text: '' }, mic: { phase: 'idle' }, tts: { error: '', key: '', phase: 'idle' } })
    const voice = { ...VOICE_API, state: vs }
    a = V.reactive({ friend: F(), log: [], noBar: true, voice, active: true })
    return { a, b: V.reactive({ friend: F({ id: 'M1/p2', partnerId: 'p_' + 'b'.repeat(20), nick: '小文' }), log: [], noBar: true, voice, active: false }) }
  })
  try {
    await settle(m)
    vs.tts.error = '這支手機沒有可用的中文語音，念不出來。'; await settle(m)
    assert.deepEqual(records.map(r => r.friendId), ['M1/p1'])
  } finally { m.unmount() }
})

test('長按編號：開啟 GitHub 的提示在 repo 名長時超過 30 字，只上條、不寫進對話尾端（跳轉類不留記錄）', async () => {
  const real = globalThis.setTimeout, held = []
  globalThis.setTimeout = (f, ms, ...a) => (ms === 500 ? (held.push(f), 'press') : real(f, ms, ...a))
  const m = await mountShell(V => V.reactive({ friend: F(), log: [], noBar: true }))
  try {
    const ref = document.createElement('span')
    ref.className = 'msg-ref'; ref.setAttribute('data-ref', 'github'); ref.setAttribute('data-n', '1234'); ref.setAttribute('data-repo', 'GsEnergy/GsStack')
    document.body.appendChild(ref)
    cp.onRefDown({ target: ref, pointerType: 'touch', clientX: 0, clientY: 0 })
    assert.equal(held.length, 1, '長按排了 0.5 秒的計時')
    held[0](); await settle(m)
    assert.equal(barText(m), '開啟 GitHub GsEnergy/GsStack#1234')
    assert.equal([...barText(m)].length, 31, '31 個字，超過一行的字數門檻 30')
    assert.deepEqual(records, [], '跳轉類提示不留記錄')
  } finally { globalThis.setTimeout = real; m.unmount() }
})

test('手機：存檔進行中切到另一位夥伴，失敗與記錄落在當初那一位，不落到新那位（窗格跨夥伴重用）', async () => {
  let rejectSave, props
  const m = await mountShell(V => (props = V.reactive({ friend: F(), log: fileLog(), noBar: true, phone: true, photoApi: { save: () => new Promise((_, rej) => { rejectSave = rej }), reveal: async () => {} } })))
  try {
    await clickSave(m)
    assert.equal(typeof rejectSave, 'function', '存檔進行中')
    props.friend = F({ id: 'M1/p2', partnerId: 'p_' + 'b'.repeat(20), nick: '小文' }); await settle(m)
    rejectSave(new Error('磁碟已滿，沒有存好')); await settle(m)
    assert.equal(records.length, 1, '失敗留一筆記錄')
    assert.equal(records[0].friendId, 'M1/p1', '記在當初存檔的那一位（asn阿藍），不是現在看著的小文'); assert.equal(records[0].tone, 'fail'); assert.match(records[0].text, /磁碟已滿/)
    assert.ok(m.find('.typing .usage-bar'), '新那位的條上沒有那一位的失敗說明')
  } finally { m.unmount() }
})

test('遠端等待中快到期的固定尾巴：條上分兩段，等待那一句＋不截的「・1 分鐘後結束」；完整字放 tooltip；沒有按鈕；沒有固定頭', async () => {
  const m = await mountShell(V => V.reactive({ friend: F(), log: [], noBar: true }))
  try {
    // 條上的狀態由真的 remoteBarState 算出來（遠端打字的那一句 #2762 拿掉了，固定尾巴目前只剩這一種遠端狀態在用；別台連線的尾巴見 being-viewed-bar.test.mjs）
    const { remoteBarState } = await import('../../ui/lib/term/term-remote.mjs')
    const { INPUT_TEXT } = await import('../../ui/lib/term/term-remote-input.mjs')
    const s = remoteBarState({ phase: 'waiting', soon: true, note: '', warn: '', main: { waiting: INPUT_TEXT.waiting } })
    const text = `${INPUT_TEXT.waiting}・1 分鐘後結束`, tail = '・1 分鐘後結束'
    assert.deepEqual(s, { text, level: 'warn', tail })
    cp.setRemoteBar('input', s); await settle(m)
    const b = bar(m), spans = [...b.children]
    assert.deepEqual(spans.map(x => x.tagName), ['SPAN', 'SPAN'])
    assert.deepEqual(spans.map(x => x.textContent), [INPUT_TEXT.waiting, tail], '沒有固定頭：前面只有 .bar-text，後面是固定尾')
    assert.ok(spans[0].classList.contains('bar-text'), '只有前面那段是會被截尾的 .bar-text')
    assert.equal(spans.every(x => x.getAttribute('title') === text), true, '完整字放 tooltip')
    assert.match(b.className, /typing-warn/); assertNoEl(b, 'button')
    // 沒有固定頭尾的訊息：只有 .bar-text 一段
    cp.setRemoteBar('input', null); await settle(m)
    cp.setRemoteBar('view', { level: 'warn', text: '看畫面的時間快到了' }); await settle(m)
    assert.deepEqual([...bar(m).children].map(s => s.className), ['bar-text'])
    assert.equal(barText(m), '看畫面的時間快到了')
  } finally { m.unmount() }
})
