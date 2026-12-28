import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { createPostText, createUnsent } from '../../ui/lib/chat/unsent.mjs'
import { memStore } from '../helpers.mjs'

const PID = 'p_' + 'a'.repeat(20), MIN = 60_000, T0 = Date.parse('2026-12-27T02:00:00Z')
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

async function world(t) {
  const w = { t: T0, mails: [], net: 'ok', asked: 0, read: false, sent: [], during: null }
  t.mock.method(console, 'info', () => {})
  const put = p => {
    const had = p.client_id && w.mails.find(m => m.cid === p.client_id)
    if (had) return had
    w.mails.push({ id: uuid(w.mails.length + 1), cid: p.client_id, dir: 'me', body: p.body ?? '', at: w.t, from: p.from ?? 'T' })
    return w.mails.at(-1)
  }
  w.put = put
  const transport = {
    list: async () => ({ members: [{ id: 'W', agents: [{ name: '佩佩', status: 'idle', partner_id: PID }] }, { id: 'T2', name: '客廳電腦', agents: [] }] }),
    inbox: async () => ({ messages: [] }),
    ack: async () => ({}),
    sentStatus: async ids => { w.asked += 1; return ids.map(id => ({ id, delivered_at: 'x', acked_at: w.read ? 'y' : null })) },
    history: async () => ({ messages: w.mails.map(m => ({ id: m.id, dir: m.dir, body: m.body, created_at: new Date(m.at).toISOString(), from_node: m.from })) }),
    send: async p => {
      w.sent.push(p)
      if (w.net === 'down') throw new Error('send 連線失敗')
      const m = put(p)
      await w.during?.()
      if (w.net === 'reply-lost') throw new Error('send 連線失敗')
      return { id: m.id }
    },
    sendAttachment: async p => { const m = put({ ...p, body: p.caption }); await w.during?.(); return { id: m.id, attachment_id: uuid(900), name: 'a.webp', bytes: 9 } },
  }
  w.core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: '我', now: () => w.t, isChatWatched: async () => true, pollMs: 9e8, rosterMs: 9e8, statusPollMs: 9e8, log: () => {} })
  await w.core.start()
  t.after(() => w.core.stop())
  w.id = [...w.core.friends.keys()][0]
  w.open = () => createUnsent({ post: createPostText({ hub: null, getCore: () => w.core }), now: () => w.t })
  w.out = w.open()
  w.rows = (out = w.out) => out.rows(w.id, w.core.viewOf(w.id)).map(r => r.text)
  w.said = text => w.core.viewOf(w.id).filter(m => m.k === 'me' && m.text === text).length
  w.reread = () => w.core.syncHistory(w.id, { force: true })
  w.restart = () => { const out = w.open(); out.restore(JSON.parse(JSON.stringify(w.out.saved().unsent ?? []))); return out }
  w.say = async (text, { net = 'ok', wait = 1000 } = {}) => { w.net = net; await w.out.send(w.id, text); w.net = 'ok'; w.t += wait }
  w.heard = async (n, body) => w.core.pull('test', [{ id: uuid(n), to_agent: '我', from_node: 'W', from_agent: '佩佩', from_partner_id: PID, body, created_at: new Date(w.t).toISOString() }])
  return w
}

test('#8449 一對一：後台收下了、回應掉了，重讀看到那一則之後「沒有送到」自己收掉，重開也不再出現', async t => {
  const w = await world(t)
  await w.say('明天十點開會', { net: 'reply-lost' })
  assert.deepEqual(w.rows(), ['明天十點開會'], '還沒讀回來：不知道有沒有到')
  const again = w.restart()
  await w.reread()
  assert.deepEqual([w.said('明天十點開會'), w.rows(), w.rows(again)], [1, [], []], '重開之後才讀回來也認得')
  assert.deepEqual(w.out.rows(w.id, []), [], '記錄捲出範圍也不會再冒出來')
  assert.equal(w.out.saved().unsent, undefined)
})

test('#8449 一對一：這台的時鐘快了或慢了幾分鐘，照樣認得', async t => {
  for (const off of [-5 * MIN, 5 * MIN]) {
    const w = await world(t)
    w.t += off
    w.during = () => { w.mails.at(-1).at = T0 }
    await w.say('到了', { net: 'reply-lost' })
    await w.reread()
    assert.deepEqual(w.rows(), [], `差 ${off / MIN} 分鐘`)
  }
})

test('#8449 一對一：同一句先後送兩次，第一次真的沒到、第二次到了，第一則留著，重開後也一樣', async t => {
  const w = await world(t)
  await w.say('好', { net: 'down' })
  await w.say('好')
  await w.reread()
  assert.deepEqual([w.said('好'), w.rows(), w.rows(w.restart())], [1, ['好'], ['好']])
})

test('#8449 一對一：同一句先到一次、幾秒後再送一次沒到，不把前一則當成這一則', async t => {
  const w = await world(t)
  await w.say('好')
  await w.say('好', { net: 'down' })
  await w.reread()
  assert.deepEqual([w.rows(), w.rows(w.restart())], [['好'], ['好']])
  const later = w.restart()
  w.put({ body: '好' })
  await w.reread()
  assert.deepEqual([w.rows(), w.rows(later)], [[], []], '後來真的多一則才收掉')
})

test('#8449 一對一：剛送到一則就重開，馬上再送同一句沒到，不把重開前那則當成這一則', async t => {
  const w = await world(t)
  await w.say('好')
  w.out = w.open()
  await w.say('好', { net: 'down' })
  await w.reread()
  assert.deepEqual([w.said('好'), w.rows()], [1, ['好']])
})

test('#8449 一對一：另一台電腦送的同一句、對方說的同一句、自己說的別句都不算送到', async t => {
  const w = await world(t)
  await w.say('好', { net: 'down' })
  w.put({ body: '好', from: 'T2' })
  w.put({ body: '好的' })
  await w.heard(500, '好')
  await w.reread()
  assert.deepEqual([w.said('好'), w.rows()], [1, ['好']])
})

test('#8449 一對一：連兩則一樣的都沒等到回應，後台只收到一則就留一則；重送的正是收下的那則時，留下的是另一則', async t => {
  for (const [first, second, said, left] of [['reply-lost', 'down', 2, []], ['down', 'reply-lost', 1, ['好']]]) {
    const w = await world(t)
    await w.say('好', { net: first })
    await w.say('好', { net: second })
    await w.reread()
    assert.deepEqual(w.rows(), ['好'])
    await w.out.act(w.id, w.out.rows(w.id, w.core.viewOf(w.id))[0].n, 'retry')
    await w.reread()
    assert.deepEqual([w.said('好'), w.rows()], [said, left], `${first}、${second}`)
  }
})

test('#8449 一對一：等後台回應時名單剛好更新，送完照樣顯示等對方回信，下一則不會又接到舊的那封', async t => {
  const w = await world(t)
  const friend = () => w.core.friends.get(w.id)
  for (const send of [() => w.core.send(w.id, 'A'), () => w.core.sendAttachment(w.id, { kind: 'image', name: 'a.webp', data: 'AA' })]) {
    w.during = null
    await w.heard(600 + w.mails.length, '要 A 還是 B？')
    assert.ok(friend().replyTo)
    const before = friend()
    w.during = () => w.core.refreshRoster()
    assert.deepEqual(await send(), { ok: true })
    assert.notEqual(friend(), before, '名單真的換過一份')
    assert.deepEqual([friend().waiting, friend().replyTo], [true, null])
    w.during = null
    await w.core.send(w.id, '另外問你別的事')
    assert.equal(w.sent.at(-1).reply_to, undefined)
  }
})

test('#8449 電腦時鐘往回撥一小時：對方已讀照樣在一分鐘內更新', async t => {
  const w = await world(t)
  await w.core.send(w.id, '到了嗎')
  w.t += MIN
  await w.core.refreshSentStatus('poll')
  w.t -= 60 * MIN
  w.read = true
  for (let i = 0; i < 4; i++) { w.t += 15_000; await w.core.refreshSentStatus('poll') }
  assert.ok(w.core.logOf(w.id)[0].ackedAt)
})
