import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPhonePhotoApi } from '../../ui/pages/list/phone-photo.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { DEFAULT_IMPLS, transportsFor } from '../../ui/shells/transports.mjs'
import { phoneStack, itemUri } from '../helpers/phone-shell.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function phoneApi() {
  const st = phoneStack()
  const shared = []
  st.bridge.shareFile = async (...a) => { shared.push(a); return { ok: true } }
  const fetched = []
  const phone = { ...st.rust, fetch: async (id, expiresAt) => { fetched.push([id, expiresAt]); return { name: 'a.png', mime: 'image/png', data_url: PNG } } }
  const api = createPhonePhotoApi({ phone, bridge: st.bridge })
  return { st, api, fetched, shared }
}

test('#5006 照片傳輸：電腦拿電腦那份、手機拿手機那份（存進「下載」、開下載清單、分享、沒有開啟檔案）', async () => {
  const desktop = transportsFor(capsDesktop).photo
  assert.equal(desktop, DEFAULT_IMPLS.desktop.photo)
  assert.equal(typeof desktop.open, 'function')
  assert.equal(desktop.share, undefined)
  const phone = transportsFor(capsAndroid).photo
  assert.equal(phone, DEFAULT_IMPLS.phone.photo)
  for (const m of ['fetch', 'save', 'reveal', 'savedState', 'savedRecord']) assert.equal(typeof phone[m], 'function', m)
  assert.equal(phone.open, undefined)

  const { st, api, fetched, shared } = phoneApi()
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

  await api.share('att-1', 'a.png')
  assert.deepEqual(fetched.at(-1), ['att-1', null])
  assert.equal(shared.length, 1)
  assert.deepEqual(shared[0].slice(0, 2), ['a.png', 'image/png'])
})

test('#5006 照片傳輸：名單頁經 ops-transport 取 photoApi，不再自己用 isPhone 挑兩份', () => {
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /import \{ accountAuthApi, phoneUsageApi, photoApi \} from '\.\/ops-transport\.mjs'/)
  assert.doesNotMatch(list, /createListPhotoApi|mobilePhotoApi|listPhotoApi/)
  assert.match(list, /loadOlder, photoApi, shotApi/)
  assert.doesNotMatch(jsSource('ui/pages/list/phone-photo.mjs'), /isPhone/)
})
