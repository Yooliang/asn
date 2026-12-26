import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLinkCore, makeLink, LINK_DEFAULTS } from '../../ui/lib/link/link-core.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const V = JSON.parse(fs.readFileSync(path.join(root, 'shared/test-vectors/link-core.json'), 'utf8'))

test('#6202 共用向量：預設值與向量檔一致，每個案例逐步動作與結尾狀態都對上', () => {
  assert.deepEqual(LINK_DEFAULTS, V.defaults)
  assert.ok(V.cases.length >= 8)
  for (const c of V.cases) {
    const core = createLinkCore(c.config)
    c.events.forEach((event, i) => assert.deepEqual(core.handle(event), c.expect[i], `${c.name} 第 ${i + 1} 步`))
    assert.deepEqual(core.snapshot(), c.final, c.name)
  }
})

function fakeParts() {
  let now = 0
  let timerId = 0
  const timers = new Map()
  const sent = []
  const sunk = []
  const saved = []
  const https = []
  const transport = {
    open() { this.opened = (this.opened ?? 0) + 1 },
    close() { this.closed = (this.closed ?? 0) + 1 },
    send(frame) { sent.push(frame) },
  }
  const clock = {
    now: () => now,
    after(ms, fn) { const id = ++timerId; timers.set(id, { at: now + ms, fn }); return id },
    cancel(id) { timers.delete(id) },
  }
  const advance = (to) => {
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= to).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      timers.delete(due[0])
      now = due[1].at
      due[1].fn()
    }
    now = to
  }
  return { transport, clock, sent, sunk, saved, https, advance, sink: (f) => sunk.push(f), store: { load: () => 5, save: (s) => saved.push(s) }, fallback: async (a, b) => { https.push([a, b]); return { via: 'https' } } }
}

test('#6202 工廠：傳輸、落地、游標、計時、備援五個零件照核心動作走', async () => {
  const p = fakeParts()
  const link = makeLink(p)
  link.start()
  assert.equal(p.transport.opened, 1)
  assert.equal(link.state(), 'connecting')
  p.transport.onopen()
  assert.deepEqual(p.sent, [{ v: 1, t: 'resume', cursor: 5 }])
  p.transport.onmessage({ v: 1, t: 'msg', seq: 6, b: 'a' })
  p.transport.onmessage({ v: 1, t: 'msg', seq: 8, b: 'c' })
  assert.deepEqual(p.saved, [6])
  assert.deepEqual(p.sent.at(-1), { v: 1, t: 'resume', cursor: 6 })
  assert.deepEqual(p.sunk, [{ v: 1, t: 'msg', seq: 6, b: 'a' }, { t: 'resync', cursor: 6 }])
  const ok = link.request('whoami')
  const req = p.sent.at(-1)
  p.transport.onmessage({ v: 1, t: 'res', id: req.id, ok: true, b: { me: 1 } })
  assert.deepEqual(await ok, { me: 1 })
  const slow = link.request('send', { client_id: 'c1' }, { retry: true })
  p.advance(8000)
  assert.equal(p.sent.filter((f) => f.t === 'req').length, 3)
  p.advance(16000)
  assert.deepEqual(await slow, { via: 'https' })
  assert.deepEqual(p.https, [['send', { client_id: 'c1' }]])
  const stuck = link.request('room_post', { text: 'hi' })
  const rejection = assert.rejects(stuck, (err) => err.code === 'stopped')
  link.stop()
  await rejection
  assert.equal(link.state(), 'stopped')
})

test('#6202 工廠：沒有備援零件時連不上直接失敗，不靜默掛著', async () => {
  const p = fakeParts()
  const link = makeLink({ ...p, fallback: undefined })
  link.start()
  await assert.rejects(link.request('whoami'), (err) => err.code === 'fallback')
})

test('#6202 工廠：sink 失敗游標不前進、退回重拉，計時照常跑；重拉完設定游標後繼續交', () => {
  const p = fakeParts()
  let failOnce = true
  const link = makeLink({ ...p, sink: (f) => { if (f.seq === 6 && failOnce) { failOnce = false; throw new Error('disk full') } p.sunk.push(f) } })
  link.start()
  p.transport.onopen()
  assert.throws(() => p.transport.onmessage({ v: 1, t: 'msg', seq: 6, b: 'a' }), /disk full/)
  assert.deepEqual(p.saved, [])
  assert.deepEqual(p.sunk, [{ t: 'resync', cursor: 5 }])
  assert.deepEqual(p.sent.at(-1), { v: 1, t: 'resume', cursor: 5 })
  p.advance(30000)
  assert.deepEqual(p.sent.at(-1), { v: 1, t: 'ping' })
  p.transport.onmessage({ v: 1, t: 'msg', seq: 6, b: 'a' })
  assert.deepEqual(p.saved, [6])
  p.transport.onmessage({ v: 1, t: 'msg', seq: 8, b: 'c' })
  p.transport.onmessage({ v: 1, t: 'msg', seq: 9, b: 'd' })
  assert.equal(p.sunk.filter((f) => f.t === 'resync').length, 2)
  link.resynced(9)
  assert.deepEqual(p.saved, [6, 9])
  p.transport.onmessage({ v: 1, t: 'msg', seq: 10, b: 'e' })
  assert.deepEqual(p.saved, [6, 9, 10])
  assert.deepEqual(p.sunk.at(-1), { v: 1, t: 'msg', seq: 10, b: 'e' })
})

test('#6211 工廠：只收到被取代的關閉碼、沒收到通知，也照樣等滿才重連；一般斷線馬上重連', () => {
  const reopenedAfter = (code) => {
    const p = fakeParts()
    makeLink(p).start()
    p.transport.onopen()
    p.transport.onclose(code)
    p.advance(LINK_DEFAULTS.replacedMs - 1)
    return p.transport.opened > 1
  }
  assert.equal(reopenedAfter(4409), false)
  assert.equal(reopenedAfter(1006), true)
})
