import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createOpRunner, runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OPS_GOING_KEY, createOpShare } from '../../ui/lib/partner/op-share.mjs'
import { opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { PID, fid } from '../fake-relay.mjs'
import { currentResult, dismissResult } from '../helpers/page-result.mjs'

const who = (name, engine = 'pi') => ({ id: fid('H', name), node: 'H', partnerId: PID('H', name), agent: name, nick: name, status: 'busy', engine, device: '設備' })
const tick = async (n = 15) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 1)) }
const soon = p => Promise.race([p, tick(60).then(() => ({ phase: 'pending', text: '還沒有結果' }))])
const CASES = [
  { op: 'model', first: { model: 'anthropic/claude-sonnet-5' }, other: { model: 'openai/gpt-6' }, refused: /切換模型還在做，這次沒有送出/, ok: '已切換模型。' },
  { op: 'rename', first: { newName: '阿一' }, other: { newName: '阿二' }, refused: /改名還在做，這次沒有送出/, ok: '已改名。' },
  { op: 'handover', engine: 'claude', first: { note: '先看測試' }, other: { note: '先寫文件' }, refused: /補充的話沒有送出/, ok: '已換班，新視窗接手了' },
]

const worlds = []
afterEach(async () => { for (const w of worlds.splice(0)) w.finish(); await tick(); dismissResult() })

function world() {
  const w = { sent: [], ops: [], t: 1_000_000, windows: [] }
  w.finish = (status = 'ok', result = {}) => { for (const o of w.ops) if (o.status === 'taken') Object.assign(o, { status, result, detail: null }) }
  w.open = ({ bar = true, share = null, flights = new Map() } = {}) => {
    const win = { state: { runs: {} }, records: [], timers: [], dones: [], gone: false }
    const api = {
      partnerOp: async body => { w.sent.push(body.model ?? body.new_name ?? body.note ?? ''); w.ops.push({ id: `op${w.ops.length + 1}`, status: 'taken', detail: 'stage:queued' }); return { id: w.ops.at(-1).id } },
      partnerOps: async ids => (win.gone ? new Promise(() => {}) : { ops: w.ops.filter(o => ids.includes(o.id)).map(o => ({ ...o })) }),
    }
    win.runner = createOpRunner({
      api, state: win.state, flights, share, failInBar: () => bar, now: () => w.t,
      setTimer: f => { win.timers.push(f); return win.timers.length }, clearTimer: n => { win.timers[n - 1] = null },
      onRecord: e => win.records.push(e), onDone: e => win.dones.push(e.input),
      run: (a, f, op, i, h) => runPartnerOp(a, f, op, i, { ...h, now: () => w.t, pollMs: 1 }),
    })
    win.text = f => win.state.runs[f.id]?.view.text ?? ''
    win.timeUp = () => { for (const f of win.timers.splice(0)) f?.() }
    w.windows.push(win)
    return win
  }
  w.share = extra => createOpShare({ now: () => w.t, sleep: async ms => { w.t += ms; await tick(1) }, ...extra })
  worlds.push(w)
  return w
}

test('#8656 還在做就換了內容再按：明說這次沒有送出，收掉後接著看原本那次；做完只說原本那次', async () => {
  for (const { op, engine, first, other, refused, ok } of CASES) {
    const w = world(), win = w.open(), f = who('小明', engine)
    const a = win.runner.start(f, op, first)
    await tick()
    const going = win.text(f)
    const b = await soon(win.runner.start(f, op, other))
    await tick()
    assert.equal(w.sent.length, 1, op)
    assert.equal(b.phase, 'failed', op)
    assert.match(b.text, refused)
    assert.equal(win.text(f), b.text, `${op}：原本那次的進度不蓋掉這句`)
    assert.doesNotMatch(b.text, /再按一次就會重試/)
    assert.deepEqual(win.records.map(r => [r.text, r.rid]), [[`小明：${b.text}`, undefined]], op)
    win.timeUp()
    assert.equal(win.text(f), going, `${op}：接著看原本那次`)
    w.finish()
    assert.equal((await a).text, ok)
    assert.equal(win.text(f), ok)
    assert.deepEqual(win.records.map(r => r.text), [`小明：${b.text}`, `小明：${ok}`])
    assert.deepEqual(win.dones, [first], op)
    win.timeUp()
    assert.equal(win.text(f), '', op)
  }
})

test('#8656 那句話還在畫面上，原本那次就做完了：收掉後不把舊進度叫回來', async () => {
  const { op, first, other } = CASES[0]
  const w = world(), win = w.open(), f = who('小明')
  const a = win.runner.start(f, op, first)
  await tick()
  await soon(win.runner.start(f, op, other))
  w.finish()
  await a
  await tick()
  win.timeUp()
  assert.equal(win.text(f), '')
  void win.runner.start(f, op, other)
  await tick()
  assert.deepEqual(w.sent, ['anthropic[claude-sonnet-5]', 'openai[gpt-6]'], '做完後再按就送得出去')
})

test('#8656 沒開著對話：跳提示說沒有送出，名單上照樣看得到原本那次的進度', async () => {
  for (const { op, engine, first, other, refused } of CASES) {
    dismissResult()
    const w = world(), win = w.open({ bar: false }), f = who('小明', engine)
    void win.runner.start(f, op, first)
    await tick()
    const going = win.text(f)
    await soon(win.runner.start(f, op, other))
    assert.match(currentResult().text, refused, op)
    assert.notEqual(going, '')
    assert.equal(win.text(f), going, op)
    assert.equal(w.sent.length, 1, op)
  }
})

test('#8656 內容一樣連按兩下照舊只算一次；換班再按沒寫補充的話也算同一次', async () => {
  for (const { op, engine, first, ok } of CASES) for (const again of op === 'handover' ? [first, {}, { note: '  ' }] : [first]) {
    const w = world(), win = w.open(), f = who('小明', engine)
    const a = win.runner.start(f, op, first)
    await tick()
    const b = win.runner.start(f, op, { ...again })
    await tick()
    w.finish()
    assert.deepEqual([(await a).text, (await b).text], [ok, ok], op)
    assert.equal(w.sent.length, 1, op)
    assert.equal(win.records.length, 1, op)
  }
})

test('#8656 另一個視窗正在做：內容不一樣就說沒有送出，一樣就接著看；原本那次的紀錄不會被抹掉', async () => {
  for (const { op, engine, first, other, refused, ok } of CASES) {
    const w = world(), share = w.share(), f = who('小明', engine)
    const list = w.open({ share }), chat = w.open({ share })
    const a = list.runner.start(f, op, first)
    await tick()
    const b = await soon(chat.runner.start(f, op, other))
    assert.match(b.text, refused)
    assert.equal(chat.text(f), b.text, op)
    assert.deepEqual(chat.records.map(r => r.rid), [undefined], op)
    assert.match((await soon(chat.runner.start(f, op, other))).text, refused, `${op}：再按還是認得前一次`)
    const c = chat.runner.start(f, op, first)
    await tick()
    assert.equal(w.sent.length, 1, op)
    w.finish()
    assert.deepEqual([(await a).text, (await c).text], [ok, ok], op)
    const d = chat.runner.start(f, op, other)
    await tick()
    assert.equal(w.sent.length, 2, `${op}：做完後照常送`)
    w.finish()
    assert.equal((await d).text, ok)
  }
})

test('#8656 看不出另一個視窗在做什麼內容（舊的那筆沒帶）：不說這次好了', async () => {
  for (const { op, engine, first, refused } of CASES) {
    const w = world(), share = w.share(), f = who('小明', engine), chat = w.open({ share })
    w.ops.push({ id: 'op1', status: 'taken' })
    share.load([{ friendId: f.id, what: op, opId: 'op1', sentAt: w.t }])
    assert.match((await soon(chat.runner.start(f, op, first))).text, refused)
    assert.deepEqual(w.sent, [], op)
  }
})

test('#8656 重新整理後也一樣：同樣的內容接回同一次，不一樣的說沒有送出；存著的那筆看不到內文', async () => {
  for (const { op, engine, first, other, refused, ok } of CASES) {
    const m = new Map(), storage = { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
    const w = world(), f = who('小明', engine), before = w.open({ share: w.share({ persist: true, storage }) })
    void before.runner.start(f, op, first)
    await tick()
    before.gone = true
    assert.ok(!m.get(OPS_GOING_KEY).includes(w.sent[0]), op)
    const page = w.open({ share: w.share({ persist: true, storage }) })
    page.runner.resume([f])
    await tick()
    assert.match((await soon(page.runner.start(f, op, other))).text, refused)
    const c = page.runner.start(f, op, first)
    await tick()
    assert.equal(w.sent.length, 1, op)
    w.finish()
    assert.equal((await c).text, ok)
  }
})

test('#8656 #8673 pi 還在忙、電腦說已排隊：畫面與對話記錄寫已排隊，不寫已切換、已改名；只有電腦說會通知才寫會通知', async () => {
  for (const { op, first, ok } of CASES.slice(0, 2)) {
    for (const [result, want] of [[{ engine: 'pi', queued: true, tells_failure: true }, /^已排隊：它做完這一輪才會.*會在對話裡告訴你。$/], [{ engine: 'pi', queued: true, tells_failure: false }, /不會另外通知。$/], [{ engine: 'pi', queued: true }, /^已排隊：它做完這一輪才會.*不會另外通知。$/], [{ engine: 'pi' }, ok], [{ engine: 'pi', queued: false }, ok]]) {
      const w = world(), win = w.open(), f = who('小明')
      const a = win.runner.start(f, op, first)
      await tick()
      w.finish('ok', result)
      const v = await a
      if (want instanceof RegExp) { assert.match(v.text, want); assert.doesNotMatch(v.text, /已切換|已改名/) } else assert.equal(v.text, want)
      assert.equal(win.text(f), v.text)
      assert.deepEqual(win.records.map(r => r.text), [`小明：${v.text}`])
    }
  }
  assert.equal(opProgressView({ status: 'ok', result: { queued: true } }, { op: 'close' }).text, '視窗已關閉，對話記錄還在。')
})
