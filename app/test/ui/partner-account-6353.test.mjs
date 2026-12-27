import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { NO_NODE, reportAt, rosterJson } from '../../../supabase/test/_partner_account_cases.mjs'
import { rosterView } from '../../ui/lib/account/account-roster.mjs'
import { accountPartners } from '../../ui/lib/account/quota-wall.mjs'
import { OTHER_REGIONS, VENDOR_PI_PROVIDER } from '../../ui/lib/launch/pi-models.mjs'
import { accountVendorOf, needsOwnReport, PI_NOT_COUNTED } from '../../ui/lib/partner/partner-vendor.mjs'
import { displayVendorKey } from '../../ui/lib/roster/tabs.mjs'
import { vendorBadgeHtml, vendorIconSvg } from '../../ui/lib/roster/vendor-icons.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'
import { withDeviceBuddies } from '../../ui/lib/device/device-buddies.mjs'
import { usageAccountOf } from '../../ui/lib/usage/usage-account.mjs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'

const V = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/partner-account.json', import.meta.url), 'utf8'))
const now = Date.parse('2026-12-24T02:00:00Z')

function pageAccounts(c, devices) {
  const roster = rosterJson(c, now)
  const online = n => c.device?.[n]?.online !== false
  const friends = c.partners.map(p => ({
    id: p.id, nick: p.id, node: p.node, engine: p.engine ?? '', ...(p.model ? { model: p.model } : {}), ...(p.pi_auth ? { piAuth: p.pi_auth } : {}), status: online(p.node) ? 'online' : 'offline',
    usage: usageOf({ compact: 0, ...(typeof p.custom === 'boolean' ? { custom_config: p.custom } : {}) }),
  }))
  const reports = Object.fromEntries(devices.map(n => [n, {
    asnOnline: online(n), reportedAt: reportAt(c, n, now),
    accounts: c.accounts.filter(a => !NO_NODE.includes(a.vendor)).flatMap(a => (a.on ?? []).filter(o => o.node === n).map(o => ({ vendor: a.vendor, email: a.account, plan: '', current: o.current }))),
  }]))
  const tree = withDeviceBuddies(buildDeviceTree({ friends, selfNode: 'Z', roster, reports, now }), { friends, selfNode: 'Z' })
  const vendors = rosterView(roster, { now }).vendors
  const out = Object.fromEntries(c.partners.map(p => [p.id, null]))
  for (const v of vendors) for (const a of v.accounts) for (const p of accountPartners(vendors, { vendor: v.key, account: a.account }, tree)) {
    out[p.id] = out[p.id] === null ? a.account : `${out[p.id]}＋${a.account}`
  }
  return out
}

test('#6353 夥伴用哪個帳號：帳號頁抽屜照共用案例逐筆答對', () => {
  assert.ok(V.cases.length >= 20)
  for (const c of V.cases) assert.deepEqual(pageAccounts(c, V.devices), c.expect, c.name)
})

test('#1917 用量那一格寫的帳號：經 pi 用 Codex、Grok 的和電腦上的 Muse Code，跟帳號頁同一條規則', () => {
  let checked = 0
  for (const c of V.cases) for (const p of c.partners.map(p => ({ ...p, piAuth: p.pi_auth })).filter(p => needsOwnReport(p) || (String(p.engine ?? '').toLowerCase() === 'pi' && ['codex', 'grok', ''].includes(accountVendorOf(p))))) {
    const got = usageAccountOf(p, rosterJson(c, now))
    assert.equal(got.email || null, c.expect[p.id], `${c.name}：${p.id}`)
    assert.equal(got.unknown === true, c.expect[p.id] === null)
    checked++
  }
  assert.ok(checked >= 15)
})

test('#6353 只有「那台現在算不算數」兩邊看的東西不同：帳號頁看設備在不在線', () => {
  assert.equal(V.gates.length, 2)
  for (const c of V.gates) assert.deepEqual(pageAccounts(c, V.devices), c.page, c.name)
})

test('#6353 後台測試吃同一份案例', () => {
  const sql = fs.readFileSync(new URL('../../../supabase/test/quota_rule_align_sql.test.mjs', import.meta.url), 'utf8')
  for (const f of ['partner-account.json', 'quota-state.json']) assert.ok(sql.includes(`shared/test-vectors/${f}`), f)
})

const PROVIDERS = Object.entries(VENDOR_PI_PROVIDER).filter(([vendor]) => !PI_NOT_COUNTED.includes(vendor)).flatMap(([vendor, provider]) => [provider, ...(OTHER_REGIONS[vendor] ?? [])].map(p => [p, vendor]))

test('#1917 經 pi 時算哪一家：照提供者對回廠商，對不到就空白', () => {
  for (const [provider, vendor] of PROVIDERS) assert.equal(accountVendorOf({ engine: 'pi', model: `${provider}/x`, piAuth: 'oauth' }), vendor)
  for (const piAuth of ['api_key', '', undefined]) assert.equal(accountVendorOf({ engine: 'pi', model: 'xai/grok-4', piAuth }), '', `Grok 用金鑰或問不到：${piAuth}`)
  for (const model of ['anthropic/claude-opus-5-6', 'xai/grok-4', 'openai/gpt-5', 'openrouter/deepseek/deepseek-chat', 'deepseek-chat', '/x', '', null]) assert.equal(accountVendorOf({ engine: ' PI ', model }), '', String(model))
  assert.equal(accountVendorOf({ engine: '', model: 'xai/grok-4' }), 'claude')
  assert.equal(accountVendorOf({ engine: 'Codex' }), 'codex')
})

test('#1917 後台的提供者對照和畫面同一份：有帳號額度的廠商一家不少、寫法相同', () => {
  const dir = new URL('../../../supabase/migrations/', import.meta.url)
  const sql = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(f => fs.readFileSync(new URL(f, dir), 'utf8')).filter(s => s.includes('function relay.partner_account(')).at(-1)
  const listed = sql.match(/v_engine not in \(([^)]+)\)/)[1].match(/[a-z]+/g)
  const backend = [...sql.matchAll(/when '([a-z-]+)' then '([a-z]+)'/g)].map(m => [m[1], m[2]])
  assert.deepEqual(backend.sort(), PROVIDERS.filter(([, vendor]) => listed.includes(vendor)).sort())
})

test('#1917 Muse 分得出是電腦上的程式還是雲端：引擎名不同，圖示、分組、設備頁都歸 Muse', () => {
  const cli = { id: 'k', nick: 'k', node: 'W', engine: 'muse-code' }, cloud = { ...cli, id: 'm', engine: 'muse' }
  assert.deepEqual([cli, cloud].map(displayVendorKey), ['muse', 'muse'])
  assert.equal(vendorBadgeHtml(cli), vendorIconSvg('muse'))
  assert.deepEqual([cli, cloud].map(accountVendorOf), ['muse', 'muse'])
  assert.deepEqual([cli, cloud].map(needsOwnReport), [true, false])
  const [row] = buildDeviceTree({ friends: [{ ...cli, status: 'online' }], selfNode: 'Z', now }).filter(d => d.key === 'W')
  assert.deepEqual(row.vendors.map(v => v.key), ['muse'])
  assert.notEqual(row.cloud, true)
})
