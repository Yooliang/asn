import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createListPhotoApi } from '../../ui/pages/list/phone-photo.mjs'
import { phoneStack, itemUri } from '../helpers/phone-shell.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function phoneApi() {
  const st = phoneStack()
  const fetched = []
  const phone = { ...st.rust, fetch: async (id, expiresAt) => { fetched.push([id, expiresAt]); return { name: 'a.png', mime: 'image/png', data_url: PNG } } }
  const api = createListPhotoApi({ isPhone: true, desktop: { save: async () => { throw new Error('不該走電腦那份') } }, phone, bridge: st.bridge })
  return { st, api, fetched }
}

test('#4291 第 1 項：電腦照舊拿電腦的 photoApi；手機拿手機那份（存進「下載」、開下載清單、分享、沒有開啟檔案）', async () => {
  const desktop = { save: async () => '/tmp/x', open: async () => {} }
  assert.equal(createListPhotoApi({ isPhone: false, desktop, phone: {}, bridge: null }), desktop)

  const { st, api, fetched } = phoneApi()
  assert.equal(typeof api.open, 'undefined')
  assert.equal(typeof api.share, 'function')

  const label = await api.save('att-1', 'a.png')
  assert.equal(label, '下載/ASN/a.png')
  assert.deepEqual(st.calls.rustSave, [['att-1', 'a.png']])
  assert.equal(st.calls.export.length, 1)
  await api.savedRecord('att-1', label)
  assert.deepEqual(st.calls.rustRecord, [['att-1', '下載/ASN/a.png', itemUri(1001)]])
  assert.deepEqual(await api.savedState(['att-1']), [{ id: 'att-1', state: 'here', can_open: false }])

  await api.reveal('att-1')
  assert.equal(st.calls.open, 1)

  const shared = []
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { share: async d => { shared.push(d) }, canShare: () => true } })
  try { await api.share('att-1', 'a.png') } finally { Object.defineProperty(globalThis, 'navigator', nav) }
  assert.deepEqual(fetched.at(-1), ['att-1', null])
  assert.equal(shared.length, 1)
  assert.equal(shared[0].files[0].name, 'a.png')
})

test('#4291 第 1 項：名單頁把手機那份交給對話區與通知頁，不再直接傳電腦的 photoApi', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /const listPhotoApi = createListPhotoApi\(\{ isPhone, desktop: photoApi, phone: mobilePhotoApi, bridge: phoneShell/)
  assert.match(list, /loadOlder, photoApi: listPhotoApi, shotApi/)
  assert.doesNotMatch(list, /loadOlder, photoApi, shotApi/)
})
