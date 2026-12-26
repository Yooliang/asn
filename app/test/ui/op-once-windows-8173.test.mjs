import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createOpRunner, pageFlights, runPartnerOp } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { OP_SENDING_MS, createOpShare, opShare } from '../../ui/lib/partner/op-share.mjs'
import { PID, fid } from '../fake-relay.mjs'
import { currentResult, dismissResult } from '../helpers/page-result.mjs'

const read = p => readFileSync(new URL(`../../ui/pages/${p}`, import.meta.url), 'utf8')
const CHAT = read('chat/chat.js'), LIST = read('list/chat-open.mjs'), ROSTER = read('list/core-roster.mjs')
const pick = (src, re) => re.exec(src)?.[1] ?? assert.fail(`接線不見了：${re}`)
const wire = {
  chatTell: pick(CHAT, /^ +(opShare\.onTell = [^\n]*)$/m), chatState: pick(CHAT, /subscribe\('asn:state', (s => \{ opShare[^\n]*\})\)$/m),
  listTell: pick(LIST, /^(opShare\.onTell = [^\n]*)$/m), listHear: pick(LIST, /c\.op === 'op-going'\) (\{[^\n]*\})$/m), snapshot: pick(ROSTER, /emit\('asn:state', \{[^\n]*(opsGoing: [^\n,}]*),[^\n]*\}\)$/m),
}
const who = name => ({ id: fid('H', name), node: 'H', partnerId: PID('H', name), agent: name, nick: name, status: 'offline', engine: 'claude', device: '設備' })
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 1)) }
const copy = x => JSON.parse(JSON.stringify(x))

const worlds = []
afterEach(() => { for (const w of worlds.splice(0)) { w.queryDown = false; finish(w) } })
function world() {
  const w = { ops: [], sent: [], asked: 0, hold: null, sendDown: false, queryDown: false, t: 1_000_000, chats: [] }
  const api = win => ({
    partnerOp: async body => {
      if (win.closed) return new Promise(() => {})
      w.sent.push([win.name, body.op])
      if (w.ops.some(o => o.op === body.op && o.status === 'claimed')) throw new Error('這個視窗還有一個操作在進行中，請等它完成再試')
      if (w.sendDown) throw new Error('HTTP 503')
      const row = { id: `op${w.ops.length + 1}`, op: body.op, status: 'claimed' }
      w.ops.push(row)
      if (w.hold) await w.hold
      return { id: row.id }
    },
    partnerOps: async ids => { w.asked++; if (win.closed) return new Promise(() => {}); if (w.queryDown) throw new Error('HTTP 503'); return { ops: w.ops.filter(o => ids.includes(o.id)).map(copy) } },
  })
  const open = name => {
    const win = { name, closed: false, records: [], state: { runs: {} }, share: createOpShare({ now: () => w.t, sleep: async ms => { w.t += ms; await tick(1) } }) }
    win.runner = createOpRunner({
      api: api(win), state: win.state, flights: new Map(), share: win.share, failInBar: () => true, setTimer: () => 1, clearTimer: () => {}, now: () => w.t,
      onRecord: e => win.records.push(e), run: (a, f, op, i, h) => runPartnerOp(a, f, op, i, { ...h, now: () => w.t, pollMs: 1 }),
    })
    win.text = f => win.state.runs[f.id]?.view.text ?? ''
    win.press = (f, op = 'resume') => win.runner.start(f, op, {})
    return win
  }
  worlds.push(w)
  const list = w.list = open('名單')
  const sync = () => { const s = copy(new Function('opShare', `return { ${wire.snapshot} }`)(list.share)); for (const c of w.chats) c.onState(s) }
  new Function('opShare', 'sync', wire.listTell)(list.share, sync)
  const onCmd = new Function('opShare', 'sync', 'c', `if (c.op === 'op-going') ${wire.listHear}`)
  w.openChat = () => {
    const c = open('對話')
    new Function('opShare', 'emit', wire.chatTell)(c.share, (evt, p) => { if (!c.closed && !list.closed && evt === 'asn:cmd') onCmd(list.share, sync, copy(p)) })
    c.onState = new Function('opShare', `return ${wire.chatState}`)(c.share)
    w.chats.push(c)
    sync()
    return c
  }
  w.close = win => { win.closed = true; w.chats = w.chats.filter(x => x !== win) }
  w.chat = w.openChat()
  return w
}
const finish = (w, status = 'ok', detail) => { for (const o of w.ops) if (o.status === 'claimed') Object.assign(o, { status, ...(detail ? { detail } : {}) }) }

test('#8173 名單視窗按過還在做，對話視窗再按（反過來也是）：只送一次，後按的那邊接著看到同一個進度與結果，對話裡只留一行', async () => {
  for (const [first, second] of [['list', 'chat'], ['chat', 'list']]) {
    const w = world(), f = who('小文')
    const a = w[first].press(f)
    await tick()
    const b = w[second].press(f)
    await tick()
    assert.equal(w.sent.length, 1, first)
    assert.equal(w[second].text(f), w[first].text(f))
    assert.match(w[second].text(f), /正在|處理/)
    finish(w)
    assert.deepEqual([(await a).phase, (await b).phase], ['done', 'done'])
    assert.equal(w.chat.text(f), w.list.text(f))
    assert.match(w.chat.text(f), /已喚醒/)
    const rids = [...w.list.records, ...w.chat.records].map(e => e.rid)
    assert.deepEqual(rids, ['op1', 'op1'], '同一個編號，記錄合成一行')
  }
})

test('#8173 失敗時兩邊都寫原本那次的原因，不多一句「還有一個操作在進行中」', async () => {
  dismissResult()
  const w = world(), f = who('小文')
  const a = w.list.press(f)
  await tick()
  const b = w.chat.press(f)
  await tick()
  finish(w, 'failed', '不行')
  assert.deepEqual([(await a).text, (await b).text].map(t => t.includes('還有一個操作')), [false, false])
  assert.equal(w.chat.text(f), w.list.text(f))
  assert.equal(w.sent.length, 1)
  assert.equal(currentResult().text, '')
})

test('#8173 第一個視窗還在送、編號還沒回來：後按的等它，不另外送', async () => {
  const w = world(), f = who('小文')
  let go
  w.hold = new Promise(r => { go = r })
  const a = w.list.press(f)
  const b = w.chat.press(f)
  await tick()
  assert.equal(w.sent.length, 1)
  go()
  await tick()
  finish(w)
  assert.deepEqual([(await a).phase, (await b).phase, w.sent.length], ['done', 'done', 1])
})

test('#8173 做完或失敗後，另一個視窗再按照常再送', async () => {
  for (const status of ['ok', 'failed']) {
    const w = world(), f = who('小文')
    const a = w.list.press(f)
    await tick()
    finish(w, status)
    await a
    w.chat.press(f)
    await tick()
    assert.deepEqual(w.sent, [['名單', 'resume'], ['對話', 'resume']], status)
  }
})

test('#8173 按過的那個視窗關掉了：還在做就接著看到完；早就做完就再送，不把舊結果當成這次的', async () => {
  const w = world(), f = who('小文')
  w.chat.press(f)
  await tick()
  w.close(w.chat)
  const b = w.list.press(f)
  await tick()
  assert.equal(w.sent.length, 1)
  finish(w)
  assert.equal((await b).phase, 'done')
  const v = world()
  v.chat.press(f)
  await tick()
  v.close(v.chat)
  finish(v)
  v.t += 3_600_000
  v.list.press(f)
  await tick()
  assert.deepEqual(v.sent, [['對話', 'resume'], ['名單', 'resume']])
  assert.match(v.list.text(f), /正在|處理/)
})

test('#8173 送到一半視窗就關掉、編號永遠不會回來：最多等一下就自己送，不會按不動', async () => {
  const w = world(), f = who('小文')
  w.chat.share.tell({ friendId: f.id, what: 'resume', opId: '', sentAt: w.t })
  w.close(w.chat)
  const t0 = w.t
  w.list.press(f)
  for (let i = 0; i < 100 && !w.sent.length; i++) await tick()
  assert.deepEqual(w.sent, [['名單', 'resume']])
  assert.ok(w.t - t0 <= OP_SENDING_MS + 1000, String(w.t - t0))
  const v = world()
  v.chat.share.tell({ friendId: f.id, what: 'resume', opId: '', sentAt: v.t + 60_000 })
  v.close(v.chat)
  v.list.press(f)
  await tick()
  assert.equal(v.sent.length, 1, '電腦時間往回調過也不會一直等')
})

test('#8173 查不到原本那次的狀態就照常送，由後台決定收不收', async () => {
  const w = world(), f = who('小文')
  w.chat.press(f)
  await tick()
  w.close(w.chat)
  w.queryDown = true
  w.ops[0].status = 'ok'
  w.list.press(f)
  await tick()
  assert.equal(w.sent.length, 2)
})

test('#8173 換班進行中，另一個視窗按關閉視窗照舊送得出去；別的夥伴也不受影響', async () => {
  const w = world()
  w.list.press(who('小文'), 'handover')
  await tick()
  w.chat.press(who('小文'), 'close')
  await tick()
  assert.deepEqual(w.sent, [['名單', 'handover'], ['對話', 'close']])
  const v = world()
  v.list.press(who('小文'))
  await tick()
  v.chat.press(who('小武'))
  await tick()
  assert.equal(v.sent.length, 2)
})

test('#8173 名單按過之後才打開對話視窗，也接得上', async () => {
  const w = world(), f = who('小文')
  w.list.press(f)
  await tick()
  const late = w.openChat()
  late.press(f)
  await tick()
  assert.equal(w.sent.length, 1)
})

test('#8173 前一次收尾的通知晚到，不會把新的一次抹掉', async () => {
  const w = world(), f = who('小文')
  w.list.press(f)
  await tick()
  w.chat.share.tell({ friendId: f.id, what: 'resume', opId: 'op0', done: true })
  w.chat.press(f)
  await tick()
  assert.equal(w.sent.length, 1)
})

test('#8173 送出當下就失敗：另一個視窗再按馬上送，不用等', async () => {
  const w = world(), f = who('小文')
  w.sendDown = true
  assert.equal((await w.list.press(f)).phase, 'failed')
  w.sendDown = false
  const t0 = w.t
  w.chat.press(f)
  await tick()
  assert.deepEqual([w.sent.length, w.t - t0], [2, 0])
})

test('#8173 兩個入口用的那一份就是會告訴別的視窗的那一份；封存不算在內，自己另開一份的不說', async () => {
  const f = who('小文'), opened = []
  const run = (_a, _f, op, _i, h) => { h.onSend?.('op7', 5); return new Promise(r => opened.push(() => r({ phase: 'done', done: true, text: 'x' }))) }
  const page = createOpRunner({ api: {}, state: { runs: {} }, flights: pageFlights, run, setTimer: () => 1 })
  const doing = [page.start(f, 'resume', {}), page.start(f, 'archive', {}), createOpRunner({ api: {}, state: { runs: {} }, run, setTimer: () => 1 }).start(f, 'close', {})]
  assert.deepEqual(opShare.list(), [{ friendId: f.id, what: 'resume', opId: 'op7', sentAt: 5 }])
  for (const go of opened) go()
  await Promise.all(doing)
  assert.deepEqual(opShare.list(), [])
})
