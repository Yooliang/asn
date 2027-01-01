import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIFF_HISTORY_MARK, mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { LIFF_CONSENT_REASON, LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { liffUnusableError } from '../../ui/lib/liff/liff-host.mjs'

const ORIGIN = 'https://line.example'
const CODE = 'Abcdefgh12345678_-xy'
const ROOM = { id: 'r1', name: '案子', members: [{ member: '~u:a' }, { member: '~u:b' }], mine: [{ member: '~u:a', unread: 0 }], last_seq: 1 }

const browser = (start, state = null) => {
  const entries = [{ path: start, state }]
  let at = 0
  const listeners = {}
  const url = () => new URL(entries[at].path, ORIGIN)
  return {
    entries,
    get at() { return at },
    paths: () => entries.map(e => e.path),
    location: { get pathname() { return url().pathname }, get search() { return url().search }, get hash() { return url().hash } },
    history: {
      get state() { return entries[at].state },
      pushState: (s, _t, path) => { entries.splice(at + 1, Infinity, { path, state: s }); at += 1 },
      replaceState: (s, _t, path) => { entries[at] = { path, state: s } },
    },
    addEventListener: (k, fn) => { listeners[k] = fn },
    back: () => {
      if (at === 0) return false
      at -= 1
      listeners.popstate?.()
      return true
    },
  }
}

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) }

const relay = ({ rooms = [ROOM] } = {}) => async (cmd, args) => {
  if (cmd === 'relay_rooms') return { rooms }
  if (cmd === 'relay_room_read') return { messages: [] }
  if (cmd === 'relay_group' && args?.action === 'group_invite_preview') return { kind: 'room', room_name: '案子', inviter_name: '阿明' }
  if (cmd === 'relay_group' && args?.action === 'group_invite_accept') return { room_id: 'r1' }
  throw new Error(`沒有準備 ${cmd}`)
}

const boot = (page, hostCall = relay(), login = { boot: async () => ({ ok: true }) }) => {
  const Vue = { reactive: x => x, createApp: () => ({ component() {}, mount() {} }) }
  return mountLiff({ Vue, login, hostCall, page, log: () => {} })
}

const newcomer = () => ({
  boot: async () => ({ ok: false, reason: LIFF_CONSENT_REASON }),
  invitePreview: async () => ({ ok: true, valid: true, inviter: '阿明', room: '案子' }),
  signup: async () => ({ ok: true }),
})

const agree = async m => {
  assert.equal(m.app.state.page, 'consent')
  m.app.state.consent.agree = true
  await m.app.signup()
  await settle()
}

test('#4409 推播直接開群組網址：上一頁退到清單，不跳出 LINE 入口；清單再上一頁才離開', async () => {
  const page = browser('/c/r1?from=push#end')
  const m = boot(page)
  assert.equal(await m.done, true)
  assert.equal(m.app.state.page, 'room')
  assert.deepEqual(page.paths(), ['/', '/c/r1?from=push#end'], '群組底下墊一筆清單，原網址（含查詢字串）留在最上面')
  assert.equal(page.at, 1)
  assert.equal(page.back(), true, '上一頁還在 LINE 入口裡')
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.list], ['/', 'list', 'ready'])
  assert.equal(page.back(), false, '清單就是最底，再退才離開')
})

test('#4409 邀請網址開加入頁：加入後換成群組，上一頁一樣退到清單', async () => {
  const page = browser(`/i/${CODE}`)
  const m = boot(page)
  await m.done
  assert.equal(m.app.state.page, 'invite')
  assert.deepEqual(page.paths(), ['/', `/i/${CODE}`])
  await m.app.join()
  await settle()
  assert.equal(m.app.state.page, 'room')
  assert.deepEqual(page.paths(), ['/', '/c/r1'], '加入頁被群組網址換掉，不留在上一頁')
  page.back()
  await settle()
  assert.equal(m.app.state.page, 'list')
})

test('#4409 從清單點進群組：不另墊清單，上一頁照樣回清單', async () => {
  const page = browser('/')
  const m = boot(page)
  await m.done
  assert.deepEqual(page.paths(), ['/'])
  await m.app.go({ kind: 'room', id: 'r1' })
  assert.deepEqual(page.paths(), ['/', '/c/r1'])
  assert.equal(page.history.state?.[LIFF_HISTORY_MARK], true)
  page.back()
  await settle()
  assert.equal(m.app.state.page, 'list')
})

test('#4409 重新整理群組頁（這一筆是入口自己推的）不再多墊一筆清單；開到不能用的群組會墊清單（#7196）', async () => {
  const again = browser('/c/r1', { [LIFF_HISTORY_MARK]: true })
  const a = boot(again)
  await a.done
  assert.equal(a.app.state.page, 'room')
  assert.deepEqual(again.paths(), ['/c/r1'])

  const gone = browser('/c/r9')
  const g = boot(gone)
  await g.done
  assert.equal(g.app.state.page, 'unusable')
  assert.deepEqual(gone.paths(), ['/', '/c/r9'], '群組不能用時底下墊清單，上一頁回得到清單')
  gone.back()
  await settle()
  assert.deepEqual([gone.location.pathname, g.app.state.page, g.app.state.list], ['/', 'list', 'ready'])
})

test('#4409 第一次來、從邀請連結進來：先同意再加入，歷程是清單＋群組兩筆，上一頁回清單', async () => {
  const page = browser(`/i/${CODE}`)
  const m = boot(page, relay(), newcomer())
  await m.done
  assert.deepEqual(page.paths(), ['/', `/i/${CODE}`], '同意頁底下就先墊好清單')
  await agree(m)
  assert.equal(m.app.state.page, 'room')
  assert.deepEqual(page.paths(), ['/', '/c/r1'])
  assert.equal(page.back(), true, '上一頁還在 LINE 入口裡')
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page], ['/', 'list'])
  assert.equal(page.back(), false)
})

test('#4409 第一次來、從推播的群組網址進來：同意後進群組，歷程是清單＋群組兩筆，上一頁回清單', async () => {
  const page = browser('/c/r1')
  const m = boot(page, relay(), newcomer())
  await m.done
  await agree(m)
  assert.equal(m.app.state.page, 'room')
  assert.deepEqual(page.paths(), ['/', '/c/r1'])
  assert.equal(page.back(), true, '上一頁還在 LINE 入口裡')
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page], ['/', 'list'])
  assert.equal(page.back(), false)
})

const ROOM2 = { ...ROOM, id: 'r2', name: '另一案' }
const changing = () => {
  const w = { rooms: [ROOM, ROOM2], left: [{ id: 'r9', name: '舊案' }], calls: [] }
  w.hostCall = async (cmd, args) => {
    w.calls.push(cmd)
    if (w.fail) throw w.fail
    if (cmd === 'relay_rooms') return { rooms: w.rooms, left_rooms: w.left }
    return relay()(cmd, args)
  }
  return w
}
const roomsRead = w => w.calls.filter(c => c === 'relay_rooms').length

test('#7196 清單點「已移出」的群組：看到無法使用，按上一頁回到清單，點別的群組進得去', async () => {
  const page = browser('/')
  const w = changing()
  const m = boot(page, w.hostCall)
  await m.done
  assert.deepEqual(m.app.state.left.map(r => r.id), ['r9'])
  assert.equal(await m.app.go({ kind: 'room', id: 'r9' }), 'unusable')
  assert.deepEqual([m.app.state.text, page.paths()], [LIFF_TEXT.unusable, ['/', '/c/r9']])
  assert.equal(page.back(), true)
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.list], ['/', 'list', 'ready'])
  assert.equal(await m.app.go({ kind: 'room', id: 'r2' }), 'room')
  assert.equal(m.app.state.room, 'r2')
})

test('#7196 人在群組裡被移出：換成無法使用，按上一頁回到清單，點別的群組進得去', async () => {
  const page = browser('/')
  const w = changing()
  const m = boot(page, w.hostCall)
  await m.done
  await m.app.go({ kind: 'room', id: 'r1' })
  w.rooms = [ROOM2]
  w.left = [{ id: 'r1', name: ROOM.name }]
  await m.app.poll.wake(true)
  assert.equal(m.app.state.page, 'unusable')
  page.back()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.left.map(r => r.id)], ['/', 'list', ['r1']])
  assert.equal(await m.app.go({ kind: 'room', id: 'r2' }), 'room')
})

test('#7196 換不到憑證才停在無法使用：按上一頁仍是無法使用，也不再打後台', async () => {
  const page = browser('/')
  const w = changing()
  const m = boot(page, w.hostCall)
  await m.done
  await m.app.go({ kind: 'room', id: 'r1' })
  w.fail = liffUnusableError('unusable')
  await m.app.poll.wake(true)
  assert.equal(m.app.state.page, 'unusable')
  const before = w.calls.length
  page.back()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, w.calls.length], ['/', 'unusable', before])
})

test('#7196 #7797 停在清單切出去再回來：不管離開多久都重讀一次清單，看到新的未讀與最後一句', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const subs = { vis: [], focus: [] }
  let visible = true
  const screen = { visible: () => visible, onVisibility: fn => subs.vis.push(fn), onFocus: fn => subs.focus.push(fn) }
  const w = changing()
  const Vue = { reactive: x => x, createApp: () => ({ component() {}, mount() {} }) }
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall: w.hostCall, page: browser('/'), screen, log: () => {} })
  await m.done
  assert.equal(roomsRead(w), 1)
  const away = async ms => {
    visible = false
    subs.vis[0]()
    t.mock.timers.tick(ms)
    visible = true
    subs.vis[0]()
    await settle()
  }
  await away(10_000)
  assert.equal(roomsRead(w), 2, '離開 10 秒回來也重讀一次')
  w.rooms = [{ ...ROOM, mine: [{ member: '~u:a', unread: 2 }], last_seq: 3, last_body: '明天開會', last_from_name: '阿華' }, ROOM2]
  await away(60_000)
  assert.equal(roomsRead(w), 3, '離開一分鐘回來重讀一次')
  const row = m.app.state.rooms.find(r => r.id === 'r1')
  assert.deepEqual([row.unread, row.last, m.app.state.list], [2, '阿華：明天開會', 'ready'])
  t.mock.timers.tick(30_000)
  await m.app.poll.tick()
  assert.equal(roomsRead(w), 3, '剛重讀過，還沒到一分鐘不問')
  t.mock.timers.tick(30_000)
  await m.app.poll.tick()
  assert.equal(roomsRead(w), 4, '停在清單一分鐘重讀一次（#8436）')
})

test('#7196 清單列出來後切出去再回來，那次重讀失敗：清單留著，點得進群組', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const subs = []
  let visible = true
  const screen = { visible: () => visible, onVisibility: fn => subs.push(fn), onFocus() {} }
  const w = changing()
  const Vue = { reactive: x => x, createApp: () => ({ component() {}, mount() {} }) }
  const m = mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall: w.hostCall, page: browser('/'), screen, log: () => {} })
  await m.done
  visible = false
  subs[0]()
  t.mock.timers.tick(60_000)
  visible = true
  w.fail = new Error('Failed to fetch')
  subs[0]()
  await settle()
  assert.equal(roomsRead(w), 2, '切回來有重讀一次')
  assert.deepEqual([m.app.state.page, m.app.state.list, m.app.state.rooms.map(r => r.id), m.app.state.left.map(r => r.id)], ['list', 'ready', ['r1', 'r2'], ['r9']])
  w.fail = null
  assert.equal(await m.app.go({ kind: 'room', id: 'r2' }), 'room')
})

test('#7196 第一次讀清單失敗、按重試又失敗：照樣寫讀不到', async () => {
  const w = changing()
  w.fail = new Error('Failed to fetch')
  const m = boot(browser('/'), w.hostCall)
  await m.done
  assert.deepEqual([m.app.state.page, m.app.state.list], ['list', 'unreadable'])
  await m.app.loadRooms()
  assert.equal(m.app.state.list, 'unreadable')
})

const holding = (w, held) => {
  const waits = []
  return { waits, call: async (cmd, args) => { if (held(cmd, args)) await new Promise(r => waits.push(r)); return w.hostCall(cmd, args) } }
}

test('#7196 點「已移出」的群組，還在讀就按上一頁：停在清單，不會又跳回無法使用', async () => {
  const page = browser('/')
  const w = changing()
  let hold = false
  const h = holding(w, cmd => hold && cmd === 'relay_rooms')
  const m = boot(page, h.call)
  await m.done
  hold = true
  const opened = m.app.go({ kind: 'room', id: 'r9' })
  await settle()
  hold = false
  page.back()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page], ['/', 'list'])
  h.waits.forEach(go => go())
  await opened
  await settle()
  assert.deepEqual([m.app.state.page, m.app.state.list], ['list', 'ready'])
})

test('#7196 點群組，還在讀就按上一頁：停在清單，不會又被帶進群組', async () => {
  const page = browser('/')
  const w = changing()
  let hold = false
  const h = holding(w, cmd => hold && cmd === 'relay_rooms')
  const m = boot(page, h.call)
  await m.done
  hold = true
  const opened = m.app.go({ kind: 'room', id: 'r2' })
  await settle()
  hold = false
  page.back()
  h.waits.forEach(go => go())
  await opened
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.room], ['/', 'list', ''])
})

const dead = Object.assign(new Error('invite_expired'), { code: 'invite_expired' })
const isPreview = (cmd, args) => cmd === 'relay_group' && args?.action === 'group_invite_preview'

test('#7196 邀請已經失效：看到無法使用，按上一頁回到清單，點得進群組', async () => {
  const page = browser(`/i/${CODE}`)
  const w = changing()
  const m = boot(page, async (cmd, args) => { if (isPreview(cmd, args)) throw dead; return w.hostCall(cmd, args) })
  await m.done
  assert.deepEqual([m.app.state.page, page.paths()], ['unusable', ['/', `/i/${CODE}`]])
  page.back()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.list], ['/', 'list', 'ready'])
  assert.equal(await m.app.go({ kind: 'room', id: 'r1' }), 'room')
})

test('#7196 失效的邀請還在讀就按上一頁：停在清單，不會又跳回無法使用', async () => {
  const page = browser('/')
  const w = changing()
  const h = holding({ hostCall: async (cmd, args) => { if (isPreview(cmd, args)) throw dead; return w.hostCall(cmd, args) } }, isPreview)
  const m = boot(page, h.call)
  await m.done
  const opened = m.app.go({ kind: 'invite', id: CODE })
  await settle()
  page.back()
  await settle()
  assert.equal(m.app.state.page, 'list')
  h.waits.forEach(go => go())
  await opened
  await settle()
  assert.deepEqual([m.app.state.page, m.app.state.list], ['list', 'ready'])
})

test('#7196 還沒有帳號、邀請已經失效：看到無法使用，按上一頁是建立帳號，建好看得到清單', async () => {
  const page = browser(`/i/${CODE}`)
  const m = boot(page, relay(), { ...newcomer(), invitePreview: async () => ({ ok: true, valid: false }) })
  await m.done
  assert.deepEqual([m.app.state.page, page.paths()], ['unusable', ['/', `/i/${CODE}`]])
  page.back()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.consent.lead], ['/', 'consent', ''])
  await agree(m)
  assert.deepEqual([m.app.state.page, m.app.state.list], ['list', 'ready'])
})

test('#7196 還沒有帳號、邀請還在讀就按上一頁：停在建立帳號，不會又跳回無法使用', async () => {
  const page = browser('/')
  let answer
  const m = boot(page, relay(), { ...newcomer(), invitePreview: () => new Promise(r => { answer = r }) })
  await m.done
  assert.equal(m.app.state.page, 'consent')
  const opened = m.app.go({ kind: 'invite', id: CODE })
  await settle()
  page.back()
  await settle()
  answer({ ok: true, valid: false })
  await opened
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.consent.lead], ['/', 'consent', ''])
})

test('#7196 連開兩個邀請，第一個比較慢才回：畫面等第二個，不照第一個的結果換', async () => {
  const CODE2 = `${CODE.slice(0, -1)}z`
  const w = changing()
  const waits = []
  const m = boot(browser('/'), async (cmd, args) => { if (isPreview(cmd, args)) { await new Promise(r => waits.push(r)); if (waits.length === 2 && args.code === CODE) throw dead } return w.hostCall(cmd, args) })
  await m.done
  const first = m.app.go({ kind: 'invite', id: CODE })
  const second = m.app.go({ kind: 'invite', id: CODE2 })
  await settle()
  waits[0]()
  await first
  assert.equal(m.app.state.page, 'loading')
  waits[1]()
  await second
  assert.equal(m.app.state.page, 'invite')

  const answers = []
  const n = boot(browser('/'), relay(), { ...newcomer(), invitePreview: () => new Promise(r => answers.push(r)) })
  await n.done
  const a = n.app.go({ kind: 'invite', id: CODE })
  const b = n.app.go({ kind: 'invite', id: CODE2 })
  await settle()
  answers[0]({ ok: true, valid: false })
  await a
  assert.equal(n.app.state.page, 'loading')
  answers[1]({ ok: true, valid: true, inviter: '阿明', room: '案子' })
  await b
  assert.equal(n.app.state.page, 'consent')
})
