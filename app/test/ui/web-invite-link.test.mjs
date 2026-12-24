import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { INVITE_LINK_KEY, cleanedInviteUrl, inviteLinkOf, pendingInviteLink, takeInviteLink } from '../../ui/lib/web/web-invite-link.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'

const CODE = 'AbCdEf0123456789_-xyz'
const quiet = () => {}
const memStore = () => {
  const m = new Map()
  return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}

test('#7437 網頁版網址帶邀請碼：收進分頁暫存、網址列清掉，別的參數留著', () => {
  assert.equal(inviteLinkOf(`?invite=%20${CODE}%20`), CODE)
  assert.equal(inviteLinkOf('?chat=g1'), null)
  assert.equal(cleanedInviteUrl({ pathname: '/', search: `?invite=${CODE}&chat=g1`, hash: '#x' }), '/?chat=g1#x')
  const storage = memStore()
  let cleaned = 0
  assert.equal(takeInviteLink({ search: `?invite=${CODE}`, storage, replace: () => { cleaned += 1 }, log: quiet }), CODE)
  assert.equal(cleaned, 1); assert.equal(storage.getItem(INVITE_LINK_KEY), CODE)
  takeInviteLink({ search: '?state=s1&code=c2', storage, replace: () => assert.fail('沒有邀請就不動網址列') })
  assert.equal(storage.getItem(INVITE_LINK_KEY), CODE, '登入回來那一次還在')
})

test('#7437 網頁版網址帶邀請碼：格式不對、暫存打不開都不留，網址列照樣清掉，記錄不寫出碼', () => {
  for (const bad of ['短', '<script>', 'a'.repeat(65), `${CODE}%2Fx`]) {
    const storage = memStore(), logs = []
    let cleaned = 0
    assert.equal(takeInviteLink({ search: `?invite=${bad}`, storage, replace: () => { cleaned += 1 }, log: (...a) => logs.push(a.join(' ')) }), null, bad)
    assert.equal(cleaned, 1); assert.equal(storage.getItem(INVITE_LINK_KEY), null); assert.equal(logs.length, 1)
    assert.ok(!logs[0].includes(bad), '記錄只寫長度')
  }
  assert.equal(takeInviteLink({ search: `?invite=${CODE}`, storage: null, replace: quiet, log: quiet }), null)
  assert.equal(takeInviteLink({ search: `?invite=${CODE}`, storage: { setItem() { throw new Error('滿了') } }, replace: quiet, log: quiet }), null)
})

test('#7437 網頁版網址帶邀請碼：只交出一次', () => {
  const storage = memStore()
  storage.setItem(INVITE_LINK_KEY, CODE)
  assert.equal(pendingInviteLink(storage, quiet), CODE)
  assert.equal(pendingInviteLink(storage, quiet), null)
  storage.setItem(INVITE_LINK_KEY, '壞掉')
  assert.equal(pendingInviteLink(storage, quiet), null)
  assert.equal(pendingInviteLink(null, quiet), null)
})

test('#7437 網頁版網址帶邀請碼：還沒登入先留著，登入後名單才拿到', async () => {
  let signedIn = false, left = CODE
  const auth = { boot: async () => {}, onChange: () => () => {}, status: () => ({ signed_in: signedIn }) }
  const host = createWebHost({ auth, takeInvite: () => { const c = left; left = null; return c } })
  assert.equal(await host.invoke('invite_pending'), null)
  assert.equal(left, CODE)
  signedIn = true
  assert.equal(await host.invoke('invite_pending'), CODE)
  assert.equal(await host.invoke('invite_pending'), null)
  assert.equal(await createWebHost({}).invoke('invite_pending'), null)
})

test('#7437 官網邀請頁說的按法跟現在的畫面一樣', () => {
  const page = fs.readFileSync(new URL('../../../site_official/public/i/index.html', import.meta.url), 'utf8')
  const list = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.ok(page.includes('按名單上的「＋」，選「加入群組」')); assert.ok(!page.includes('群組分頁'))
  assert.match(list, /groupFlow\.openJoin\(\)">加入群組/)
})
