// #2984：「更新」鈕的出現條件只有一份（跟版本紀錄的官網最新版比，不看看的人自己的版本）；版本紀錄併在 6 小時的更新檢查節奏裡重讀。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { behindSiteLatest, remoteUpdateButton } from '../../ui/lib/update/remote-update.mjs'
import { createRemoteUpdateFlow } from '../../ui/lib/update/remote-update-flow.mjs'

const rel = (...rows) => ({ phase: 'ok', entries: rows.map(([version, ...platforms]) => ({ version, platforms })) })
const button = (o = {}) => remoteUpdateButton({ mine: { W: null }, node: 'W', version: '0.3.8', releases: rel(['0.3.9', '官網']), ...o })
const src = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('出現條件：比官網最新版舊才有鈕（看的人自己是哪一版不影響）', () => {
  assert.equal(button().label, '更新')
  assert.equal(button({ version: '0.3.9' }), null, '已是最新')
  assert.equal(button({ releases: rel(['0.4.0', 'Play'], ['0.3.8', '官網']) }), null, '只上 Play 的版號不算')
  assert.equal(button({ releases: { phase: 'error', entries: [] } }), null, '讀不到')
  assert.equal(button({ releases: rel(['0.4.0', 'Play']) }), null, '沒有任何官網版')
  assert.equal(button({ version: undefined }), null, '離線沒版本')
  assert.equal(button({ mine: {} }), null, '不在本人帳號底下')
  assert.equal(button({ self: true }), null, '看的這台自己')
  assert.equal(button({ phone: true }), null, '手機沒有內建更新器')
})

test('電腦名單用同一支判斷：版本紀錄、設備平台、本機節點、手機節點都傳進去', () => {
  const roster = src('pages/list/core-roster.mjs')
  assert.match(roster, /remoteBtn = node => remoteUpdateButton\(\{[^\n]*version: asnBadge\(node\)\?\.version, releases, platform: platformOf\(node\), self: node === info\.node, phone: isPhoneNode\(node/)
})

test('「有新版」標記只看版本：比官網最新版舊就標，不看帳號、是不是手機、有沒有登入', () => {
  assert.equal(behindSiteLatest('0.3.8', rel(['0.3.9', '官網'])), true)
  assert.equal(behindSiteLatest('0.3.9', rel(['0.3.9', '官網'])), false)
  assert.equal(behindSiteLatest('0.3.8', rel(['0.3.9', 'Play'])), false)
  assert.equal(behindSiteLatest(undefined, rel(['0.3.9', '官網'])), false)
  assert.match(src('pages/list/list.html'), /class="asn-new" v-if="behindLatest\(g\.node\)" title="這台的 ASN 不是最新版">有新版</)
  const roster = src('pages/list/core-roster.mjs')
  assert.match(roster, /behindLatest = node => behindSiteLatest\(asnBadge\(node\)\?\.version, siteLog\(\), platformOf\(node\)\)/)
  assert.match(roster, /siteLog = \(\) => \(info\.shot \? \{ entries: \[\{ version: info\.version, platforms: \[SITE_PLATFORM, LINUX_PLATFORM\] \}\] \} : releases\)/, '示範截圖仍看得到標記，Linux 設備也是')
})

test('6 小時節奏：電腦與手機都在原本的更新檢查計時器裡重讀版本紀錄，沒有另開計時器', () => {
  assert.match(src('pages/list/startup-prefs.mjs'), /setInterval\(\(\) => \{ void refreshReleases\(\); if \(autoCheck\.value\) void checkUpdate\(\) \}, CHECK_MS\)/)
  assert.match(src('pages/m/boot.mjs'), /setInterval\(\(\) => \{ void releasesHook\.refresh\?\.\(\) \}, UPDATE_CHECK_MS\)/)
  assert.match(src('pages/m/use-peers-settings.mjs'), /releasesHook\.refresh = \(\) => loadRel\(\)/)
})

const rig = ({ hidden = false, request } = {}) => {
  const timers = [], sent = [], mine = { value: {} }, errs = {}
  let state = null
  const api = { remoteStatus: async () => ({ nodes: [{ id: 'W', update: state }] }), remoteRequest: request ?? (async n => { sent.push(n); state = { state: 'pending' } }) }
  const flow = createRemoteUpdateFlow({
    mine, errs, api, errorText: e => e.message, isHidden: () => hidden, now: () => 1_000_000,
    setTimer: (f, ms) => { timers.push(ms); return timers.length }, clearTimer: () => {},
  })
  return { flow, api, timers, sent, mine, errs }
}

test('共用流程：沒人在看又沒有進行中的更新就不排下一次；進行中 15 秒、進行中不重送', async () => {
  const r = rig({ hidden: true })
  await r.flow.refresh(); r.flow.schedule()
  assert.deepEqual(r.timers, [])
  await r.flow.request('W'); await r.flow.request('W')
  assert.deepEqual(r.sent, ['W'])
  assert.equal(r.timers.at(-1), 15000)
})

test('共用流程：送出失敗還原、留下原因、可以再按', async () => {
  let n = 0
  const r = rig({ request: async () => { n++; throw new Error('電腦上的 ASN 目前沒有開著') } })
  r.mine.value = { W: null }
  r.api.remoteStatus = async () => { throw new Error('連不上') }   // 之後查不到狀態：還原不能靠下一次查詢
  await r.flow.request('W')
  assert.equal(r.mine.value.W, null)
  assert.equal(r.errs.W, '電腦上的 ASN 目前沒有開著')
  await r.flow.request('W')
  assert.equal(n, 2)
})
