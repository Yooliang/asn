import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import '../helpers/saved-loc-pane.mjs'
import { createPostText, createUnsent } from '../../ui/lib/chat/unsent.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { ROOM_KEEP_MAX, roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { olderNote } from '../../ui/lib/chat/scrollback.mjs'
import { draftsOf } from '../../ui/lib/chat/draft-store.mjs'

const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')

const AT = '2026-12-27T00:00:00Z', G = 'g0123456789ab', ME = { key: '~u:me', label: '小良', member_kind: 'human', mine: true }, MING = { key: 'x:1', label: '阿明', member_kind: 'human' }
const pal = n => ({ id: `M1/p${n}`, node: 'M1', agent: `a${n}`, nick: `夥伴${n}`, engine: 'claude', status: 'idle', partnerId: 'p_' + String(n).repeat(20) })
const said = n => ({ seq: n, from: 'x:1', relation: 'other', from_kind: 'human', from_label: '阿明', body: `第 ${n} 則`, at: AT })

function mounted(t, state, wire = {}, Pane = ChatPane) {
  let props = null, pane = null
  const info = console.info
  console.info = () => {}
  const m = mountComponent({ props: ['s'], setup: p => () => Vue.h(Pane, { ...p.s, ...wire, ref: el => { pane = el ?? pane } }) }, V => ({ s: (props = V.reactive({ me: { nick: '小良', status: 'online' }, noBar: true, active: true, ...state })) }), { globals: { requestAnimationFrame: f => setTimeout(f) } })
  let up = true
  const close = () => { if (up) { up = false; m.unmount() } }
  t.after(() => { close(); console.info = info })
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  const box = () => m.find('textarea')
  return {
    m, props, settle, close, box, vm: () => pane,
    type: async text => { await m.trigger(box(), 'input', { value: text }); await settle() },
    submit: async () => { await m.trigger(box().closest('form'), 'submit'); await settle() },
    press: async (row, key) => { await m.trigger(row.querySelector(`[data-act="${key}"]`), 'click'); await settle() },
    reply: async i => {
      await m.trigger(m.find(`.msg[data-i="${i}"] .m-body`), 'contextmenu')
      await settle()
      await m.trigger(m.find('.msg-menu-item[data-key="reply"]'), 'click')
      await settle()
    },
  }
}

async function attaching(t, log = []) {
  const calls = []
  const w = mounted(t, { friend: pal(1), log }, { onAttach: (item, caption, done) => { calls.push({ name: item.name, caption, done }) } })
  await w.settle()
  const answered = async (n, r) => { await waitFor(() => calls.length >= n, { what: `送到第 ${n} 次` }); calls[n - 1].done(r); await w.settle() }
  return Object.assign(w, {
    calls, answered,
    fail: n => answered(n, { ok: false, error: '沒連上' }),
    rows: () => w.m.findAll('.msg.pend-msg'),
    pick: async names => {
      const input = w.m.find('input[type="file"][multiple]')
      Object.defineProperty(input, 'files', { value: names.map(n => new File(['abc'], n, { type: 'text/plain' })), configurable: true })
      await w.m.trigger(input, 'change')
      await w.settle()
    },
  })
}

test('#8441 附件寫了說明、等上傳時又打別的字，失敗後說明留在附件那一則，重送一起帶', async t => {
  const w = await attaching(t)
  await w.type('報價單第三版')
  await w.pick(['報價.txt'])
  await w.type('等一下我再')
  await w.fail(1)
  assert.equal(w.box().value, '等一下我再')
  assert.match(w.rows()[0].textContent, /報價單第三版/)
  await w.press(w.rows()[0], 'retry')
  await w.fail(2)
  await w.press(w.rows()[0], 'retry')
  await w.answered(3, { ok: true })
  assert.deepEqual(w.calls.map(c => c.caption), ['報價單第三版', '報價單第三版', '報價單第三版'])
  assert.equal(w.box().value, '等一下我再')
})

test('#8441 失敗時輸入框是空的：說明照舊還給輸入框；沒改過就按重送，收回去跟檔案一起送；改過就不動他的字', async t => {
  const w = await attaching(t)
  await w.type('報價單第三版')
  await w.pick(['報價.txt'])
  await w.fail(1)
  assert.equal(w.box().value, '報價單第三版')
  await w.press(w.rows()[0], 'retry')
  assert.equal(w.box().value, '')
  await w.fail(2)
  await w.type('報價單第三版，改過')
  await w.press(w.rows()[0], 'retry')
  await w.answered(3, { ok: true })
  assert.deepEqual(w.calls.map(c => c.caption), ['報價單第三版', '報價單第三版', ''])
  assert.equal(w.box().value, '報價單第三版，改過')
})

test('#8441 帶著說明的附件按刪除、或還沒重送就離開對話：說明還給那個對話的輸入框，不蓋掉新打的字', async t => {
  const w = await attaching(t)
  for (const n of [1, 2]) {
    await w.type(`說明${n}`)
    await w.pick([`${n}.txt`])
    await w.type('新打的')
    await w.fail(n)
    if (n === 1) {
      await w.press(w.rows()[0], 'remove')
      assert.deepEqual([w.rows().length, w.box().value], [0, '說明1\n新打的'])
    }
  }
  const drafts = draftsOf(w.m.container._vnode.appContext?.app ?? w.m.app)
  w.close()
  assert.equal(drafts.read(pal(1).partnerId), '說明2\n新打的')
})

test('#8441 一次傳三個都失敗：說明跟著第一個，重送那個就帶；回覆的引用也在', async t => {
  const w = await attaching(t, [{ k: 'them', text: '要哪一種格式？', t: 1 }])
  await w.reply(0)
  await w.type('用這種')
  await w.pick(['一.txt', '二.txt', '三.txt'])
  await w.type('先打別的')
  for (const n of [1, 2, 3]) await w.fail(n)
  await w.press(w.rows()[0], 'retry')
  await w.answered(4, { ok: true })
  assert.deepEqual([w.calls[3].name, w.calls[3].caption], ['一.txt', '↩ 回覆 夥伴1：要哪一種格式？\n用這種'])
})

async function room(t, { total = 2, body } = {}) {
  const msgs = Array.from({ length: total }, (_, i) => ({ ...said(i + 1), ...(body && { body }) })), posts = [], w = { down: true }
  const invoke = async (cmd, a) => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: G, name: '小組', last_seq: msgs.length, mine: [{ member: ME.key, unread: 0 }], members: [ME, MING] }] }
    if (cmd === 'relay_room_read') return { messages: msgs.filter(x => x.seq > a.since).slice(0, a.limit ?? 200), last_seq: msgs.length }
    if (cmd !== 'relay_room_post') return {}
    posts.push(a.body)
    if (w.down) throw new Error('relay_room_post 連線失敗')
    msgs.push({ seq: msgs.length + 1, from: ME.key, relation: 'mine', from_kind: 'human', body: a.body.body, at: AT })
    return { seq: msgs.length }
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: 'w', visible: () => true })
  await hub.open(G)
  return Object.assign(w, { hub, posts, msgs })
}

async function chatting(t, { friend, base, post }) {
  let w = null
  const id = friend.id, out = createUnsent({ post, changed: () => { if (w) w.props.log = [...base(), ...out.rows(id, base())] } })
  const show = () => { w.props.log = [...base(), ...out.rows(id, base())] }
  w = mounted(t, { friend, log: base() }, { onSend: (text, opts) => { void out.send(id, text, opts).then(show) }, onUnsent: (n, key) => { void out.act(id, n, key) } })
  await w.settle()
  return Object.assign(w, { show, edit: () => w.press(w.m.find('.unsent'), 'edit'), bar: () => w.m.find('.reply-bar')?.textContent ?? '' })
}

test('#8441 群組回覆沒送到，按修改：回覆的那一則還在輸入框上面，改完送出去仍然是回覆那一則，不換成同樣字的另一則', async t => {
  const g = await room(t, { body: '好' })
  const w = await chatting(t, { friend: roomPseudoFriend(g.hub.rowOf(G)), base: () => g.hub.view(G), post: createPostText({ hub: g.hub, getCore: () => null }) })
  await w.reply(0)
  await w.type('我可以')
  await w.submit()
  g.down = false
  await w.edit()
  assert.match(w.bar(), /阿明：好/)
  await w.type(`${w.box().value}，下午三點到`)
  await w.submit()
  assert.deepEqual(g.posts.map(p => p.reply_to), [1, 1])
  assert.equal(g.posts[1].body, `${g.posts[0].body}，下午三點到`)
})

test('#8441 一對一回覆沒送到，按修改：引用還在；原訊息已經不在畫面上也照原來那句引用', async t => {
  for (const kept of [true, false]) {
    let log = [{ k: 'them', text: '要哪一種格式？', t: 1 }]
    const sent = []
    let ok = false
    const w = await chatting(t, { friend: pal(2), base: () => log, post: async (_, text) => { sent.push(text); return ok ? { ok } : { ok, error: '沒連上' } } })
    await w.reply(0)
    await w.type('第二種')
    await w.submit()
    if (!kept) { log = [{ k: 'them', text: '別的話', t: 2 }]; w.show(); await w.settle() }
    ok = true
    await w.edit()
    await w.type('第二種，要附圖')
    await w.submit()
    assert.deepEqual(sent, ['↩ 回覆 夥伴2：要哪一種格式？\n第二種', '↩ 回覆 夥伴2：要哪一種格式？\n第二種，要附圖'])
    w.close()
  }
})

test('#8441 沒按回覆的那則按修改：不會多出引用；正在回覆別則又打了字，不換掉他的回覆', async t => {
  const log = [{ k: 'them', text: '甲', t: 1 }, { k: 'them', text: '乙', t: 2 }]
  const w = await chatting(t, { friend: pal(3), base: () => log, post: async () => ({ ok: false, error: '沒連上' }) })
  await w.type('普通一句')
  await w.submit()
  await w.edit()
  assert.deepEqual([w.box().value, w.bar()], ['普通一句', ''])
  await w.type('')
  await w.reply(0)
  await w.type('回甲')
  await w.submit()
  await w.reply(1)
  await w.type('回乙打到一半')
  await w.edit()
  assert.match(w.bar(), /乙/)
  assert.equal(w.box().value, '回甲\n回乙打到一半')
})

test('#8441 群組往上捲到這裡放得下的上限：講明最多顯示幾則，不說沒有更早的了；真的到頭才說沒有', async t => {
  const g = await room(t, { total: ROOM_KEEP_MAX + 200 })
  let r
  for (let i = 0; i < 60; i++) { r = await g.hub.loadOlder(G); if (r.more === false) break }
  assert.deepEqual([r, g.hub.st.logs[G].length], [{ more: false, added: 0, full: true }, ROOM_KEEP_MAX])
  const few = await room(t, { total: 120 })
  for (let i = 0; i < 10; i++) { r = await few.hub.loadOlder(G); if (r.more === false) break }
  assert.deepEqual([r.full, few.hub.st.logs[G].length], [undefined, 120])
  assert.equal(olderNote('full'), '這裡最多顯示最近 1300 則，更早的沒有刪掉，只是這裡看不到。')
  for (const [full, text] of [[true, /最多顯示最近 1300 則/], [false, /沒有更早的訊息了/]]) {
    const w = mounted(t, { friend: pal(4), log: [{ k: 'them', text: '最舊的', t: 1 }], loadOlder: async () => ({ more: false, added: 0, full }) })
    Object.defineProperty(w.m.find('.msgs'), 'clientHeight', { value: 400, configurable: true })
    await w.settle()
    await w.m.trigger(w.m.find('.msgs'), 'scroll')
    await w.settle()
    assert.match(w.m.container.textContent, text)
    w.close()
  }
})

test('#8441 在一位的終端送過字，換到另一位按修改：字放進正在看的這個輸入框', async t => {
  const FakeTerm = { name: 'TermView', props: ['friend', 'phone', 'compose', 'bar', 'readOnly', 'initial'], setup(_, { expose }) { expose({ sendLine: () => {}, takeFocus: () => false }); return () => null } }
  const Pane = { ...ChatPane, components: { ...ChatPane.components, TermView: FakeTerm } }
  const termViewApi = { state: async () => ({ state: 'ok' }), input: async () => {} }
  const w = mounted(t, { friend: pal(5), selfNode: 'M1', log: [], termViewApi }, {}, Pane)
  await w.settle()
  w.vm().toggleTerm()
  await w.settle()
  await w.type('給五號終端的指令')
  await w.submit()
  assert.equal(w.box().value, '')
  Object.assign(w.props, { friend: pal(6), log: [{ k: 'unsent', id: 'unsent-1', n: 1, text: '沒送到的那句', why: '沒連上', busy: false, first: false, t: 1 }] })
  await w.settle()
  await w.press(w.m.find('.unsent'), 'edit')
  assert.equal(w.box().value, '沒送到的那句')
  w.props.friend = pal(5)
  await w.settle()
  assert.equal(w.box().value, '')
})
