import test from 'node:test'
import assert from 'node:assert/strict'

globalThis.AsnAndroid = {}
const { caps, attrs, isPhone, shellOf } = await import('../../ui/shells/current-shell.mjs')
const { transportsFor } = await import('../../ui/shells/transports.mjs')
const { capsAndroid } = await import('../../ui/shells/caps-android.mjs')
const { capsDesktop } = await import('../../ui/shells/caps-desktop.mjs')
const { ATTRS_ANDROID, ATTRS_DESKTOP } = await import('../../ui/shells/platform-attrs.mjs')
const list = await import('../../ui/pages/list/ops-transport.mjs')

test('#3186 跑在手機外殼：能力表、版面屬性、清單頁挑到的傳輸都是手機那份', () => {
  assert.equal(isPhone, true)
  assert.equal(caps, capsAndroid)
  assert.equal(attrs, ATTRS_ANDROID)
  const phone = transportsFor(capsAndroid)
  assert.equal(list.launchApi, phone.launch)
  assert.equal(list.opsApi, phone.partnerOps)
  assert.equal(list.modelsApi, phone.models)
  assert.equal(list.siteApi, phone.site)
  assert.equal(list.launchSetupApi, undefined)
})

test('#3186 沒有手機外殼物件（電腦、網頁預覽、測試）：照電腦那份', () => {
  for (const host of [{}, undefined, { AsnAndroid: null }]) {
    assert.deepEqual(shellOf(host), { isPhone: false, caps: capsDesktop, attrs: ATTRS_DESKTOP })
  }
})
