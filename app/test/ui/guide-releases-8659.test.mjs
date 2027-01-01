import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { guideListFor } from '../../ui/lib/mobile/mobile-guides.mjs'
import { searchGuides } from '../../ui/lib/settings/guide-search.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { createReleasesLoader } = await import('../../ui/lib/update/releases.mjs')
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const ASKED = {
  刪除夥伴: 'manage', 移除設備: 'devices', 關閉夥伴: 'manage', 語音通話: 'voice', 鎖屏通知: 'notify',
  群組改名: 'groups', 忘記密碼: 'web', 換名字: 'me', 關通知: 'notify',
}

for (const platform of ['desktop', 'android']) {
  const keys = q => searchGuides(guideListFor(platform), q).map(g => g.key)
  test(`#8659 ${platform}：常用說法沒空格也找得到對的那一篇，排第一`, () => {
    for (const [q, key] of Object.entries(ASKED)) assert.equal(keys(q)[0], key, q)
  })
  test(`#8659 ${platform}：「封存夥伴」第一個是管理夥伴`, () => {
    assert.equal(keys('封存夥伴')[0], 'manage')
  })
  test(`#8659 ${platform}：打亂的字還是找不到，有空格的照舊`, () => {
    for (const q of ['夥刪伴除', '伴夥除刪', '知通關', '話通音語', '碼密記忘', '名換字']) assert.deepEqual(keys(q), [], q)
    assert.equal(keys('刪除 夥伴')[0], 'manage')
    assert.equal(keys('語音 通話')[0], 'voice')
  })
}

const T0 = Date.parse('2026-12-28T20:00:00+08:00')
const ROWS = [{ version: '0.4.30', date: '2026-12-28', lines: ['新版'], platforms: ['官網', 'Play'] }, { version: '0.4.29', date: '2026-12-27', lines: ['舊版'], platforms: ['官網'] }]

test('#8659 開詳情時重讀失敗：留著上次讀到的版本與內容，不變成查不到', async () => {
  let fail = false
  const { releases, reload } = createReleasesLoader(async () => { if (fail) throw new Error('site_releases: offline'); return ROWS }, () => false, () => T0)
  await reload()
  fail = true
  await reload()
  assert.equal(releases.phase, 'ok')
  assert.deepEqual(releases.entries.map(e => e.version), ['0.4.30', '0.4.29'])
  assert.deepEqual(releases.entries[0].lines, ['新版'])
  assert.equal(releases.loadedAt, T0)
  assert.equal(releases.failCount, 1)
  assert.equal(releases.failedAt, T0)
})

test('#8659 從沒讀到過的重讀失敗：照實說查不到，失敗次數照算', async () => {
  const { releases, reload } = createReleasesLoader(async () => { throw new Error('site_releases: offline') }, () => false, () => T0)
  await reload()
  await reload(true)
  assert.equal(releases.phase, 'error')
  assert.deepEqual(releases.entries, [])
  assert.equal(releases.failCount, 2)
})
