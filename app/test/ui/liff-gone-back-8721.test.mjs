import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountLiff } from '../../ui/lib/liff/liff-boot.mjs'
import { LIFF_TEXT } from '../../ui/lib/liff/liff-login.mjs'
import { liffUnusableError } from '../../ui/lib/liff/liff-host.mjs'
import { groupErrorText } from '../../ui/lib/rooms/groups.mjs'

const ORIGIN = 'https://line.example'
const CODE = 'Abcdefgh12345678_-xy'
const ME = '~u:a'
const ROOM = { id: 'r1', name: '案子', members: [{ member: ME }, { member: '~u:b' }], mine: [{ member: ME, unread: 0 }], last_seq: 1 }
const ROOM2 = { ...ROOM, id: 'r2', name: '另一案' }
const BACK = '回群組清單'

const browser = start => {
  const entries = [{ path: start, state: null }]
  let at = 0
  const listeners = {}
  const url = () => new URL(entries[at].path, ORIGIN)
  const back = () => {
    if (at === 0) return false
    at -= 1
    listeners.popstate?.()
    return true
  }
  return {
    paths: () => entries.map(e => e.path),
    location: { get pathname() { return url().pathname }, get search() { return url().search }, get hash() { return url().hash } },
    history: {
      get state() { return entries[at].state },
      pushState: (s, _t, path) => { entries.splice(at + 1, Infinity, { path, state: s }); at += 1 },
      replaceState: (s, _t, path) => { entries[at] = { path, state: s } },
      back,
    },
    addEventListener: (k, fn) => { listeners[k] = fn },
  }
}

const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)) }

const world = () => {
  const w = { rooms: [ROOM, ROOM2], left: [{ id: 'r9', name: '舊案' }], fail: null, invite: null }
  w.hostCall = async (cmd, args) => {
    if (w.fail) throw w.fail
    if (cmd === 'relay_rooms') return { rooms: w.rooms, left_rooms: w.left }
    if (cmd === 'relay_room_read') return { messages: [] }
    if (cmd === 'relay_group' && args?.action === 'group_invite_preview') {
      if (w.invite) throw new Error(groupErrorText(w.invite))
      return { kind: 'room', room_name: '案子', inviter_name: '阿明' }
    }
    throw new Error(`沒有準備 ${cmd}`)
  }
  return w
}

const boot = (page, w) => {
  const Vue = { reactive: x => x, createApp: () => ({ component() {}, mount() {} }) }
  return mountLiff({ Vue, login: { boot: async () => ({ ok: true }) }, hostCall: w.hostCall, page, log: () => {} })
}

const render = async app => {
  const Vue = globalThis.Vue ?? (globalThis.Vue = await import('vue'))
  const { renderToString } = await import('vue/server-renderer')
  const { LiffApp } = await import('../../ui/lib/liff/liff-app.mjs')
  return renderToString(Vue.createSSRApp(LiffApp, { app }))
}

test('#8721 清單點「已移出」的群組：無法使用頁有「回群組清單」，按了回到清單、點別的群組進得去', async () => {
  const page = browser('/')
  const w = world()
  const m = boot(page, w)
  await m.done
  assert.equal(await m.app.go({ kind: 'room', id: 'r9' }), 'unusable')
  const html = await render(m.app)
  assert.match(html, /無法使用，請聯絡邀請你的人[\s\S]*<footer class="liff-foot"><button[^>]*>(<!--\[-->)?回群組清單(<!--\]-->)?<\/button><\/footer>/)
  assert.equal(m.app.state.leave, true)
  await m.app.toList()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page, m.app.state.list], ['/', 'list', 'ready'])
  assert.equal(await m.app.go({ kind: 'room', id: 'r2' }), 'room')
})

test('#8721 從推播網址直接打開已被移出的群組：無法使用頁也有「回群組清單」，按了到清單', async () => {
  const page = browser('/c/r9')
  const w = world()
  const m = boot(page, w)
  await m.done
  await settle()
  assert.equal(m.app.state.page, 'unusable')
  assert.match(await render(m.app), new RegExp(BACK))
  await m.app.toList()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page], ['/', 'list'])
})

test('#8721 人在群組裡被移出：換成無法使用時也有「回群組清單」', async () => {
  const page = browser('/')
  const w = world()
  const m = boot(page, w)
  await m.done
  await m.app.go({ kind: 'room', id: 'r1' })
  w.rooms = [ROOM2]
  w.left = [{ id: 'r1', name: ROOM.name }]
  await m.app.poll.wake(true)
  assert.equal(m.app.state.page, 'unusable')
  assert.match(await render(m.app), new RegExp(BACK))
})

test('#8721 邀請已用過：說明那一句下面有「回群組清單」', async () => {
  const page = browser(`/i/${CODE}`)
  const w = world()
  w.invite = 'invite_used'
  const m = boot(page, w)
  await m.done
  await settle()
  assert.equal(m.app.state.page, 'unusable')
  assert.match(await render(m.app), new RegExp(BACK))
  await m.app.toList()
  await settle()
  assert.deepEqual([page.location.pathname, m.app.state.page], ['/', 'list'])
})

test('#8721 登入用不了（換不到憑證）或網址看不懂：不放「回群組清單」', async () => {
  const page = browser('/')
  const w = world()
  const m = boot(page, w)
  await m.done
  await m.app.go({ kind: 'room', id: 'r1' })
  w.fail = liffUnusableError('unusable')
  await m.app.poll.wake(true)
  assert.equal(m.app.state.page, 'unusable')
  assert.doesNotMatch(await render(m.app), new RegExp(BACK))

  const odd = boot(browser('/x/whatever'), world())
  await odd.done
  await settle()
  assert.equal(odd.app.state.page, 'unusable')
  assert.equal(odd.app.state.text, LIFF_TEXT.unusable)
  assert.doesNotMatch(await render(odd.app), new RegExp(BACK))
})
