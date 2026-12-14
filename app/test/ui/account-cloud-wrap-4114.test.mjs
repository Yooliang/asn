import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLOUD_SLOT_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { AsnAccountCard } from '../../ui/parts/account-card.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const rule = (css, sel) => new RegExp(sel.replace(/\./g, '\\.') + '\\{([^}]*)\\}').exec(css)?.[1] ?? ''

test('#4114 雲端列放不下就換行：列可換行、名稱區最少留最長狀態標籤的寬、標籤不超出名稱區', () => {
  const css = read('ui/parts/account-card.css')
  assert.match(rule(css, '.asn-acct-cloud'), /flex-wrap:wrap/, '雲端列要能換行，鈕放不下就掉到下一行靠右')
  assert.doesNotMatch(rule(css, '.asn-acct-cloud'), /flex-wrap:nowrap/)
  const basis = /flex:1 1 calc\(var\(--fs-1\) \* ([\d.]+) \+ 16px\)/.exec(rule(css, '.asn-acct-cloud .asn-acct-devname'))
  assert.ok(basis, '雲端列名稱區要有自己的最小寬度基準')
  assert.ok(Number(basis[1]) >= [...CLOUD_SLOT_TEXT.offline].length, '名稱區基準要放得下最長的狀態標籤「已配對，目前離線」')
  assert.match(rule(css, '.asn-acct-cloudstate'), /flex:none;max-width:100%/, '狀態標籤不被擠、也不超出名稱區壓到鈕')
  assert.match(rule(css, '.asn-acct-devn'), /flex-wrap:wrap/, '廠家名與狀態標籤同一行放不下時標籤換到下一行')
  assert.match(rule(css, '.asn-acct .asn-acct-cloudpartners'), /flex:none;margin-left:auto/, '加入夥伴鈕換行後仍靠右')
})

test('#4114 離線雲端列：廠家名、離線標籤、加入夥伴鈕都在同一列結構裡', () => {
  const m = mountComponent(AsnAccountCard, { vendor: 'grok', acct: { account: 'me@example.test', plan: 'max', quota: {} }, rows: [], layout: 'stack', pairable: true, cloud: { node: 'C', label: '小真', online: false, text: CLOUD_SLOT_TEXT.offline } })
  try {
    const row = m.container.querySelector('.asn-acct-cloud.is-off')
    assert.equal(row.querySelector('.asn-acct-cloudtitle').textContent.trim(), '雲端 Grok Bot')
    assert.equal(row.querySelector('.asn-acct-cloudstate').textContent.trim(), '已配對，目前離線')
    assert.equal(row.querySelector('.asn-acct-cloudpartners').textContent.trim(), '加入夥伴')
  } finally { m.unmount() }
})

test('#4114 離線雲端列冒煙夾具走真路徑：雲端代理離線時標籤是「已配對，目前離線」，280／360／390 三套外觀情境量不重疊', async () => {
  const { SCENARIOS, injectSource, tableFor } = await import('../smoke/smoke-lib.mjs')
  const { buildFriends } = await import('../../ui/lib/roster/roster.mjs')
  const { buildDeviceTree } = await import('../../ui/lib/device/device-tree.mjs')
  const { accountCloudSlot } = await import('../../ui/lib/account/account-roster.mjs')
  const vm = (await import('node:vm')).default
  const offline = SCENARIOS.filter(s => s.state?.mcloudOffline)
  assert.deepEqual(offline.map(s => s.name).sort(), ['m-cloud-paired-offline-280', 'm-cloud-paired-offline-280-line', 'm-cloud-paired-offline-280-modern', 'm-cloud-paired-offline-360', 'm-cloud-paired-offline-360-line', 'm-cloud-paired-offline-360-modern', 'm-cloud-paired-offline-390'])
  assert.ok(offline.every(s => !s.shot), '離線情境只量版面、不進截圖比對：設定清單常駐版面裡，同包改設定清單的張會讓新情境結構差異沒登記可對')
  const probe = read('test/smoke/probes/cloudClaim.mjs')
  assert.match(probe, /paired-offline/)
  assert.match(probe, /overlap\(sr, br\)/)
  assert.match(probe, /still < 3/, '量之前要等滑頁停下（鈕位置連續不變），不固定等秒數')
  const ctx = vm.createContext({}); ctx.globalThis = ctx
  vm.runInContext(injectSource(tableFor(offline[0])), ctx)
  const invoke = (cmd, args) => ctx.__TAURI__.core.invoke(cmd, args)
  const members = (await invoke('relay_list')).members
  const friends = buildFriends(members, { selfNode: 'P', selfName: '' })
  const reports = {}
  for (const m of members) {
    const v = await invoke('android_acct_list', { node: m.id })
    reports[m.id] = { error: '', asnOnline: v?.asn_online === true, reportedAt: v?.reported_at ?? '', accounts: v?.accounts ?? [] }
  }
  const devs = buildDeviceTree({ friends, selfNode: 'P', reports, selfIsPhone: true })
  assert.deepEqual(accountCloudSlot(devs, 'claude', 'me@example.com', []),
    { node: 'C', label: 'Claude 雲端', online: false, text: '已配對，目前離線' })
})
