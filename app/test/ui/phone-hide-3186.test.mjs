import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { useNarrowSettings } from '../../ui/lib/roster/narrow-settings-view.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { catsFor } from '../../ui/lib/settings/setting-needs.mjs'
import { SETTING_CATS } from '../../ui/lib/settings/settings-cats.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const fakeHistory = () => {
  const entries = [{ state: null }]
  let index = 0
  return {
    get state() { return entries[index].state },
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go() {},
  }
}

const view = phone => {
  const env = mountComponent({ template: '<i></i>' })
  const Vue = globalThis.Vue
  const st = Vue.reactive(narrowFourthState())
  const fourth = createNarrowFourth({ history: fakeHistory(), st, isNarrow: () => true, column: () => 'list', showList: () => {}, phone: () => phone })
  const v = useNarrowSettings({
    fourth, st, setSt: Vue.reactive({ acctTab: 'devices' }), summary: key => key,
    apply: () => {}, wakeDevices: () => {}, updateWaiting: () => false, phone,
  })
  return { env, v, st, fourth }
}

const PHONE_CATS = catsFor(capsAndroid, SETTING_CATS.map(c => c.key))

test('#3186 手機上的窄版設定首頁只列手機做得到的類別', () => {
  const t = view(true)
  try {
    assert.deepEqual(t.v.rows.value.map(r => r.key), PHONE_CATS)
    for (const key of ['voice', 'window', 'launch', 'usage']) assert.ok(!t.v.rows.value.some(r => r.key === key), key)
  } finally { t.env.unmount() }
})

test('#3186 手機上開設定內頁，面板拿到手機旗標與手機版面', () => {
  const t = view(true)
  try {
    for (const key of ['cloud', 'update', 'about']) {
      t.v.openCat(key)
      assert.deepEqual([t.v.panel.value.phone, t.v.panel.value.layout], [true, 'stack'], key)
    }
  } finally { t.env.unmount() }
})

test('#3186 手機上停在電腦才有的設定頁不會還原出來', () => {
  const t = view(true)
  try {
    t.v.openCat('window')
    assert.equal(t.v.panel.value, null)
  } finally { t.env.unmount() }
})

test('#3186 電腦窄版的設定類別與版面不變', () => {
  const t = view(false)
  try {
    assert.deepEqual(t.v.rows.value.map(r => r.key), SETTING_CATS.map(c => c.key))
    t.v.openCat('cloud')
    assert.deepEqual([t.v.panel.value.phone, t.v.panel.value.layout], [false, 'split'])
  } finally { t.env.unmount() }
})

test('#3186 名單頁把手機旗標交給窄版設定', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /useNarrowSettings\(\{[^}]*phone: isPhone/s)
})
