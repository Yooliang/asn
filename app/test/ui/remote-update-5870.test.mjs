import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'

globalThis.Vue = Vue
const { behindSiteLatest, latestFor, remoteUpdateButton } = await import('../../ui/lib/update/remote-update.mjs')
const { useDeviceUpdate } = await import('../../ui/lib/update/device-update.mjs')
const { createUpdateFeed, normalizeUpdateFeed } = await import('../../ui/lib/update/update-feed.mjs')
const { initialReleases, loadReleases, stampReleases } = await import('../../ui/lib/update/releases.mjs')
const { makeSiteApi } = await import('../../ui/lib/core/tauri.mjs')
const { createWebHost } = await import('../../ui/lib/web/web-host.mjs')

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const ui = p => read(`../../ui/${p}`)
const SITE_LATEST = JSON.parse(read('../../../site_official/public/update/latest.json'))
const LINUX_KEY = 'linux-x86_64'

const latestJson = (version, { linux = false } = {}) => {
  const platforms = { 'windows-x86_64': { ...SITE_LATEST.platforms['windows-x86_64'], url: `https://myasn.app/update/ASN_${version}_x64-setup.exe` } }
  if (linux) platforms[LINUX_KEY] = { ...SITE_LATEST.platforms[LINUX_KEY], url: `https://myasn.app/update/ASN_${version}_amd64.AppImage` }
  return { ...SITE_LATEST, version, platforms }
}
const feedOf = json => normalizeUpdateFeed({ version: json.version, linux: Boolean(json.platforms?.[LINUX_KEY]) })

const RECORD_ROWS = [
  { version: '0.4.4', date: '2026-12-21', lines: ['修正：更新鈕'], platforms: ['官網', 'Linux'] },
  { version: '0.4.3', date: '2026-12-20', lines: ['新增：甲'], platforms: ['官網', 'Linux', 'Play'] },
]
const records = async () => stampReleases(initialReleases(), await loadReleases(async () => RECORD_ROWS), 1)

const FEED_043 = feedOf(latestJson('0.4.3'))
const FEED_044 = feedOf(latestJson('0.4.4', { linux: true }))
const FEED_044_NO_LINUX = feedOf(latestJson('0.4.4'))

test('#5870 紀錄已到 0.4.4、latest.json 還是 0.4.3：0.4.3 的電腦不算落後、沒有「更新」鈕', async () => {
  const rel = await records()
  assert.deepEqual(FEED_043, { version: '0.4.3', linux: false })
  assert.equal(behindSiteLatest('0.4.3', rel, 'windows', FEED_043), false)
  assert.equal(remoteUpdateButton({ mine: { W: null }, node: 'W', version: '0.4.3', releases: rel, platform: 'windows', feed: FEED_043 }), null)
  assert.equal(latestFor(rel, 'windows', FEED_043), '0.4.3', '0.4.1 的電腦看到的新版是更新器拿得到的 0.4.3')
  assert.equal(behindSiteLatest('0.4.1', rel, 'windows', FEED_043), true)
})

test('#5870 latest.json 上了 0.4.4：0.4.3 的電腦落後、鈕是「更新」，一次到 0.4.4', async () => {
  const rel = await records()
  assert.equal(behindSiteLatest('0.4.3', rel, 'windows', FEED_044), true)
  assert.equal(remoteUpdateButton({ mine: { W: null }, node: 'W', version: '0.4.3', releases: rel, platform: 'windows', feed: FEED_044 })?.label, '更新')
  assert.equal(latestFor(rel, 'windows', FEED_044), '0.4.4')
})

test('#5870 latest.json 比紀錄新時照紀錄：紀錄還沒寫的版號不算', async () => {
  const rel = stampReleases(initialReleases(), await loadReleases(async () => RECORD_ROWS.slice(1)), 1)
  assert.equal(latestFor(rel, 'windows', FEED_044), '0.4.3')
  assert.equal(behindSiteLatest('0.4.3', rel, 'windows', FEED_044), false)
})

test('#5870 latest.json 有 0.4.4 但沒有 Linux 項：Linux 設備不算落後', async () => {
  const rel = await records()
  assert.deepEqual(FEED_044_NO_LINUX, { version: '0.4.4', linux: false })
  assert.equal(behindSiteLatest('0.4.3', rel, 'linux', FEED_044_NO_LINUX), false)
  assert.equal(remoteUpdateButton({ mine: { L: null }, node: 'L', version: '0.4.3', releases: rel, platform: 'linux', feed: FEED_044_NO_LINUX }), null)
  assert.equal(behindSiteLatest('0.4.3', rel, 'windows', FEED_044_NO_LINUX), true, 'Windows 照常落後')
  assert.equal(behindSiteLatest('0.4.3', rel, 'linux', FEED_044), true, '有 Linux 項就照常比')
})

test('#5870 latest.json 讀不到（null）：照紀錄', async () => {
  const rel = await records()
  assert.equal(behindSiteLatest('0.4.3', rel, 'windows', null), true)
  assert.equal(behindSiteLatest('0.4.3', rel, 'linux', null), true)
  assert.equal(latestFor(rel, 'windows', null), '0.4.4')
  assert.equal(remoteUpdateButton({ mine: { W: null }, node: 'W', version: '0.4.3', releases: rel, platform: 'windows', feed: null })?.label, '更新')
})

test('#5870 latest.json 格式不對當讀不到', () => {
  for (const bad of [null, undefined, 'x', { version: 'v0.4.3' }, { version: '0.4' }, { version: 4 }, []]) assert.equal(normalizeUpdateFeed(bad), null)
  assert.deepEqual(normalizeUpdateFeed({ version: '0.4.4', linux: 'yes' }), { version: '0.4.4', linux: false })
})

const deviceView = async (version, feed) => {
  const rel = Vue.reactive(await records())
  const scope = Vue.effectScope()
  const api = { remoteStatus: async () => ({ nodes: [{ id: 'Q', update: null }] }), remoteRequest: async () => ({}) }
  const timers = { setTimer: () => 0, clearTimer: () => {} }
  const out = scope.run(() => useDeviceUpdate({
    cur: Vue.ref({ key: 'Q', asnVersion: version, platform: 'windows' }), onScreen: Vue.ref(true), rel, feed, loadRel: async () => {}, api,
    errorText: e => String(e), visibility: { hidden: () => false, watch: () => {} }, timers,
  }))
  for (let i = 0; i < 5; i++) await Promise.resolve()
  return { out, stop: () => scope.stop() }
}

test('#5870 設備詳情（手機與電腦窄版共用）：latest.json 還是 0.4.3 時寫「已是最新」不放鈕，換成 0.4.4 後出「更新」', async () => {
  const feed = Vue.ref(FEED_043)
  const { out, stop } = await deviceView('0.4.3', feed)
  try {
    assert.deepEqual(out.devUpdate.value, { line: '已是最新' })
    feed.value = FEED_044
    assert.equal(out.devUpdate.value.line, '有新版 0.4.4')
    assert.equal(out.devUpdate.value.button?.label, '更新')
    feed.value = null
    assert.equal(out.devUpdate.value.line, '有新版 0.4.4', '讀不到 latest.json 照紀錄')
  } finally { stop() }
})

test('#5870 設備詳情：0.4.1 的電腦在 latest.json 還是 0.4.3 時寫「有新版 0.4.3」', async () => {
  const { out, stop } = await deviceView('0.4.1', Vue.ref(FEED_043))
  try {
    assert.equal(out.devUpdate.value.line, '有新版 0.4.3')
    assert.equal(out.devUpdate.value.button?.label, '更新')
  } finally { stop() }
})

test('#5870 讀 latest.json：開始就讀一次，版本紀錄每讀完一次（成功或失敗）跟著再讀；讀失敗、格式不對回 null；示範截圖不讀', async () => {
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  const rel = Vue.reactive(initialReleases())
  const answers = [{ version: '0.4.3', linux: false }, { version: '0.4.4', linux: true }, 'boom', { version: 'bad' }]
  let calls = 0
  const warn = console.warn
  console.warn = () => {}
  try {
    const feed = createUpdateFeed(async () => { const a = answers[calls++]; if (a === 'boom') throw new Error('x'); return a }, rel)
    await flush()
    assert.equal(calls, 1)
    assert.deepEqual(feed.value, { version: '0.4.3', linux: false })
    rel.loadedAt = 100
    await flush()
    assert.equal(calls, 2)
    assert.deepEqual(feed.value, { version: '0.4.4', linux: true })
    rel.failedAt = 200
    await flush()
    assert.equal(feed.value, null)
    rel.loadedAt = 300
    await flush()
    assert.equal(feed.value, null)
    rel.phase = 'loading'
    await flush()
    assert.equal(calls, 4, '讀取中不另外讀')
  } finally { console.warn = warn }
  let shotCalls = 0
  const shot = createUpdateFeed(async () => { shotCalls++; return { version: '0.4.4', linux: true } }, Vue.reactive(initialReleases()), () => true)
  await flush()
  assert.equal(shotCalls, 0)
  assert.equal(shot.value, null)
})

test('#5870 指令：電腦與手機都送 update_feed、兩份指令清單都註冊；網頁版回 null 不壞', async () => {
  const sent = []
  await makeSiteApi(async (cmd, args) => { sent.push([cmd, args]); return null }).updateFeed()
  assert.deepEqual(sent, [['update_feed', undefined]])
  const lib = read('../../src-tauri/src/lib.rs')
  const at = [...lib.matchAll(/\.invoke_handler\(/g)].map(m => m.index)
  assert.equal(at.length, 2)
  assert.ok(lib.slice(at[0], at[1]).includes('site_releases::update_feed::update_feed'), '電腦版清單')
  assert.ok(lib.slice(at[1], lib.indexOf('.setup(', at[1])).includes('site_releases::update_feed::update_feed'), '手機版清單')
  assert.equal(await createWebHost({ storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } }).invoke('update_feed'), null)
})

test('#5870 守門：名單的「有新版」與「更新」鈕、設備詳情都把 latest.json 傳進同一支判斷', () => {
  const roster = ui('pages/list/core-roster.mjs')
  assert.match(roster, /behindLatest = node => behindSiteLatest\(asnBadge\(node\)\?\.version, siteLog\(\), platformOf\(node\), updateFeed\.value\)/)
  assert.match(roster, /remoteBtn = node => remoteUpdateButton\(\{[^\n]*, feed: updateFeed\.value \}\)/)
  assert.match(roster, /import \{[^\n]*\bupdateFeed\b[^\n]*\} from '\.\/startup-prefs\.mjs'/)
  assert.match(ui('pages/list/startup-prefs.mjs'), /export const updateFeed = createUpdateFeed\(\(\) => siteApi\.updateFeed\(\), releases, \(\) => info\.shot\)/)
  const dev = ui('lib/update/device-update.mjs')
  assert.match(dev, /useDeviceUpdate\(\{[^)]*\bfeed\b/)
  assert.match(dev, /latestFor\(rel, platform, feed\?\.value\)/)
  assert.match(dev, /behindSiteLatest\(version, rel, platform, feed\?\.value\)/)
  assert.equal((dev.match(/behindSiteLatest\(/g) ?? []).length, 1, '設備詳情只經 behind 判斷，沒有漏傳 latest.json 的呼叫')
  assert.match(ui('lib/device/use-device-pane.mjs'), /useDeviceUpdate\(\{[^)]*rel, feed, loadRel/)
  assert.match(ui('pages/panel/use-panel-device.mjs'), /useDevicePane\(\{[^\n]*rel, feed, loadRel/)
  assert.equal((ui('pages/list/list.js').match(/useDevicePane\(\{[^\n]*rel: releases, feed: updateFeed, loadRel/g) ?? []).length, 2)
  const panel = ui('pages/panel/panel.js')
  assert.match(panel, /const updateFeed = createUpdateFeed\(\(\) => siteApi\.updateFeed\(\), releases\)/)
  assert.match(panel, /usePanelDevice\(\{[^\n]*rel: releases, feed: updateFeed, loadRel/)
})
