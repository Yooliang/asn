import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWebDrafts, DRAFTS_KEY, DRAFTS_MAX } from '../../ui/lib/web/web-drafts.mjs'
import { createWebLogin } from '../../ui/lib/web/web-login.mjs'
import { setDraftKeeper, usePerChatDraft } from '../../ui/lib/chat/draft-store.mjs'
import { mountComponent } from '../helpers/render.mjs'

const memStore = () => {
  const m = new Map()
  return { m, getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }
}
const ROOM = 'room:g0123456789ab', PID = 'p_aaaaaaaaaaaaaaaaaaaa'
const quiet = () => {}

function page(storage, owner, friend) {
  setDraftKeeper(createWebDrafts({ storage, owner: () => owner, log: quiet }))
  let api
  const m = mountComponent({ setup() { api = usePerChatDraft(() => friend); return () => null } })
  return { get text() { return api.draft.value }, type: t => { api.draft.value = t }, close() { m.unmount(); setDraftKeeper(null) } }
}

test('#7449 網頁被瀏覽器收掉再打開：打到一半的字還在，每個對話各記各的；送出（清空）後不留', () => {
  const storage = memStore()
  const first = page(storage, 'a@example.com', { id: ROOM })
  first.type('打到一半')
  first.close()
  const other = page(storage, 'a@example.com', { id: 'N/x', partnerId: PID })
  assert.equal(other.text, '')
  other.type('另一位')
  other.close()
  const again = page(storage, 'a@example.com', { id: ROOM })
  assert.equal(again.text, '打到一半')
  again.type('')
  again.close()
  assert.deepEqual(JSON.parse(storage.getItem(DRAFTS_KEY)).texts, { [PID]: '另一位' })
  const last = page(storage, 'a@example.com', { id: 'N/x', partnerId: PID })
  last.type('')
  last.close()
  assert.equal(storage.getItem(DRAFTS_KEY), null)
})

test('#7449 換一個帳號登入：看不到上一個帳號打的字，存的也清掉；還沒登入不存', () => {
  const storage = memStore()
  const mine = page(storage, 'a@example.com', { id: ROOM })
  mine.type('只給自己看')
  mine.close()
  const theirs = page(storage, 'b@example.com', { id: ROOM })
  assert.equal(theirs.text, '')
  theirs.close()
  assert.equal(storage.getItem(DRAFTS_KEY), null)
  const nobody = page(storage, '', { id: ROOM })
  nobody.type('沒登入')
  nobody.close()
  assert.equal(storage.m.size, 0)
})

test('#7449 按登出：存的字一起清掉；閒置到期不清，同一個帳號登入回來還在', async () => {
  const make = () => {
    let token = 't'
    const calls = []
    const login = createWebLogin({
      session: { token: () => token, signedIn: () => token !== '', setToken: v => { token = v }, clearToken: () => { token = '' } },
      store: { clear() {}, load: () => null, touch() {}, needsRenew: () => false, save() {} },
      base: '', anon: '', fetchFn: null, page: { session: memStore(), search: () => '' }, log: quiet, onLogout: () => calls.push('清'),
    })
    return { login, calls }
  }
  const out = make()
  await out.login.logout()
  assert.deepEqual(out.calls, ['清'])
  const idle = make()
  idle.login.expireFromBackend()
  assert.deepEqual(idle.calls, [])
})

test('#7449 存的內容壞掉、太大、瀏覽器不給存：照常打字，不出錯', () => {
  const storage = memStore()
  storage.setItem(DRAFTS_KEY, '{壞掉')
  const said = []
  const drafts = createWebDrafts({ storage, owner: () => 'a@example.com', log: (tag, text) => said.push(text) })
  assert.deepEqual(drafts.load(), {})
  assert.equal(storage.getItem(DRAFTS_KEY), null)
  drafts.save({ [ROOM]: '字'.repeat(DRAFTS_MAX) })
  assert.match(said.at(-1), /drafts 太多，這次不存/)
  assert.equal(storage.getItem(DRAFTS_KEY), null)
  const full = createWebDrafts({ storage: { ...memStore(), setItem() { throw new Error('QuotaExceededError') } }, owner: () => 'a@example.com', log: quiet })
  assert.doesNotThrow(() => full.save({ [ROOM]: '字' }))
  assert.deepEqual(createWebDrafts({ storage: null, owner: () => 'a@example.com', log: quiet }).load(), {})
})
