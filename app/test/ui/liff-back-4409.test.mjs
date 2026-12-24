import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIFF_HISTORY_MARK, mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { LIFF_CONSENT_REASON } from '../../ui/lib/liff/liff-login.mjs'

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

test('#4409 重新整理群組頁（這一筆是入口自己推的）不再多墊一筆清單；開到無法使用頁也不墊', async () => {
  const again = browser('/c/r1', { [LIFF_HISTORY_MARK]: true })
  const a = boot(again)
  await a.done
  assert.equal(a.app.state.page, 'room')
  assert.deepEqual(again.paths(), ['/c/r1'])

  const gone = browser('/c/r9')
  const g = boot(gone)
  await g.done
  assert.equal(g.app.state.page, 'unusable')
  assert.deepEqual(gone.paths(), ['/c/r9'], '無法使用頁不留可退的清單，免得退回去仍是同一頁')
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
