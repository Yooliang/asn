import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLOUD_PAIR_VENDORS, CLOUD_SLOT_TEXT, accountCloudSlot, accountDeviceRows } from '../../ui/lib/account/account-roster.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const MAIL = 'me@example.test'
const dev = (key, label, over = {}) => ({ key, label, self: false, hidden: false, removed: false, kind: '電腦', vendors: [], online: true, ...over })
const claude = emails => [{ key: 'claude', switchable: false, switchHint: '', accounts: emails.map(email => ({ email, current: true })) }]
const used = (node, label, current = true) => ({ node, label, current })

test('#3521 每個帳號卡都有「雲端」一格：沒有雲端代理回報這個帳號時是空的（尚未配對）', () => {
  const devices = [dev('W', '工作機', { vendors: claude([MAIL]) }), dev('C', '小真', { cloud: true, vendors: claude(['other@example.test']) })]
  assert.equal(accountCloudSlot(devices, 'claude', MAIL, [used('W', '工作機')]), null)
  assert.equal(CLOUD_SLOT_TEXT.title, '雲端')
  assert.equal(CLOUD_SLOT_TEXT.empty, '尚未配對')
})

test('#3521 雲端代理加入並回報帳號後：填進那個帳號的「雲端」格，不再當成一般設備列；在線寫「已連線」，離線寫「已配對，目前離線」', () => {
  const cloud = dev('C', '小真', { cloud: true })
  const devices = [dev('W', '工作機', { vendors: claude([MAIL]) }), dev('H', '30家用', { vendors: claude([MAIL]) }), cloud]
  const usedOn = [used('W', '工作機'), used('H', '30家用', false), used('C', '小真')]
  assert.deepEqual(accountCloudSlot(devices, 'claude', MAIL.toUpperCase(), usedOn), { node: 'C', label: '小真', online: true, text: '已連線' })
  assert.deepEqual(accountDeviceRows(devices, 'claude', MAIL, usedOn).map(r => r.node), ['W', 'H'], '雲端代理不在設備列裡重複出現')
  const off = [devices[0], devices[1], { ...cloud, online: false }]
  assert.deepEqual(accountCloudSlot(off, 'claude', MAIL, usedOn), { node: 'C', label: '小真', online: false, text: '已配對，目前離線' })
  const reported = [devices[0], dev('C', '小真', { cloud: true, vendors: claude([MAIL]) })]
  assert.equal(accountCloudSlot(reported, 'claude', MAIL, [])?.node, 'C', '設備樹裡的帳號回報也算')
  assert.equal(accountCloudSlot(reported, 'codex', MAIL, []), null, '別家廠牌的卡不算')
  assert.equal(accountCloudSlot([{ ...cloud, removed: true }], 'claude', MAIL, usedOn), null, '已移除的不算')
})

test('#3521 帳號卡元件畫「雲端」格（雲端代理能回報的廠牌一定畫），電腦與手機的殼都把同一支 accountCloudSlot 交給卡片', () => {
  const card = read('ui/parts/account-card.mjs')
  assert.match(card, /cloud: \{ type: Object, default: null \}/)
  assert.match(card, /<div class="asn-acct-devs" v-if="rows\.length \|\| hasCloud"[^>]* role="group"/, '有雲端欄的廠牌，沒有設備也畫設備欄')
  assert.match(card, /hasCloud = computed\(\(\) => Boolean\(props\.cloud\) \|\| CLOUD_PAIR_VENDORS\.includes\(props\.vendor\)\)/)
  assert.match(card, /emits: \['switch', 'relogin', 'pair', 'partners'\]/)
  assert.deepEqual(CLOUD_PAIR_VENDORS, ['claude', 'codex', 'grok'])
  assert.match(card, /class="asn-acct-cloudstate">\{\{ CLOUD_SLOT_TEXT\.empty \}\}/)
  assert.match(card, /class="asn-acct-clouddot" role="img" :title="cloud\.text" :aria-label="cloud\.text"/)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /<asn-account-card [^>]*:cloud="cloudSlotOf\(v\.key, a\)"/)
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /cloudSlotOf = \(vendor, a\) => accountCloudSlot\(allDevs\.value, vendor, a\?\.account, a\?\.usedOn\)/)
  assert.match(read('ui/pages/m/m.html'), /<asn-account-card [^>]*:cloud="acctCloudSlot\(v\.key, a\)"/)
  assert.match(read('ui/pages/m/use-account-switch.mjs'), /acctCloudSlot = \(vendor, a\) => accountCloudSlot\(acctDevs\.value, vendor, a\?\.account, a\?\.usedOn\)/)
  const m = read('ui/pages/m/m.js')
  assert.equal((m.match(/acctCloudSlot, claimFlow/g) || []).length, 2, '手機殼要把這兩個交給畫面')
  for (const t of Object.values(CLOUD_SLOT_TEXT)) assert.doesNotMatch(t, /[A-Za-z]/)
  const css = read('ui/parts/account-card.css')
  for (const c of ['asn-acct-cloud', 'asn-acct-clouddot', 'asn-acct-cloudname', 'asn-acct-cloudstate', 'asn-acct-cloudpair']) assert.match(css, new RegExp(`\\.${c}\\{`))
})
