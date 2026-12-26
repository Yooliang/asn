import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { DEFAULT_NAME, agoText, cleanName, joined, rowView, rowsFromList, startCloudPoll } from '../../ui/lib/account/cloud-invite.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { srcModule } from '../helpers/rs-module.mjs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const NOW = Date.parse('2026-10-22T12:00:00Z')

test('名稱：去空白、1～40 字、不含控制字元', () => {
  assert.equal(cleanName('  小真 '), '小真')
  assert.equal(cleanName(''), '')
  assert.equal(cleanName('   '), '')
  assert.equal(cleanName('a\nb'), '')
  assert.equal(cleanName(null), '')
  assert.equal([...cleanName('字'.repeat(40))].length, 40)
  assert.equal(cleanName('字'.repeat(41)), '')
  assert.equal(DEFAULT_NAME, '雲端代理')
})

test('多久以前', () => {
  assert.equal(agoText('2026-10-22T11:59:30Z', NOW), '不到 1 分鐘前')
  assert.equal(agoText('2026-10-22T11:55:00Z', NOW), '5 分鐘前')
  assert.equal(agoText('2026-10-22T09:00:00Z', NOW), '3 小時前')
  assert.equal(agoText('2026-10-20T12:00:00Z', NOW), '2 天前')
  assert.equal(agoText('壞掉', NOW), '')
  assert.equal(agoText(null, NOW), '')
})

test('清單一列：從沒上線＝等代理上線；在線；離線帶最後上線時間；不顯示節點代號', () => {
  assert.deepEqual(rowView({ id: 't5-a', name: '小真', last_seen_at: null, online: false }, NOW).status, '等代理上線')
  assert.equal(rowView({ id: 't5-a', name: '小真', last_seen_at: null }, NOW).state, 'waiting')
  const on = rowView({ id: 't5-a', name: '小真', last_seen_at: '2026-10-22T11:59:00Z', online: true }, NOW)
  assert.deepEqual([on.state, on.status], ['online', '在線'])
  const off = rowView({ id: 't5-a', name: '小真', last_seen_at: '2026-10-22T09:00:00Z', online: false }, NOW)
  assert.deepEqual([off.state, off.status], ['offline', '離線，最後上線：3 小時前'])
  assert.equal(rowView({ id: 'x', name: '' }, NOW).name, '雲端代理', '沒名字給預設，不退回代號')
})

test('後台回應 → 清單：格式不對的丟掉；剛建立的代理有人連上來才算已加入', () => {
  assert.deepEqual(rowsFromList(null), [])
  assert.deepEqual(rowsFromList({ nodes: 'x' }), [])
  const rows = rowsFromList({ nodes: [{ id: 'a', name: 'A', last_seen_at: null }, null, { name: '沒代號' }, { id: 'b', name: 'B', last_seen_at: '2026-10-22T11:59:00Z', online: true }] }, NOW)
  assert.deepEqual(rows.map(r => r.id), ['a', 'b'])
  assert.equal(joined(rows, 'a'), false)
  assert.equal(joined(rows, 'b'), true)
  assert.equal(joined(rows, 'zzz'), false)
})

test('#4251 電腦與窄版的設定頁不再有「邀請雲端代理」', async () => {
  globalThis.Vue = Vue
  const st = { accounts: { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', trustOwn: false, autoAdd: false, autoNote: '', mod: '', remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }, notify: {}, upd: { status: { tone: 'ok', head: '', lines: [] } } }
  for (const k of ['cloud', 'devices', 'accounts', 'look']) assert.ok(!(await renderToString(Vue.createSSRApp({ render: () => Vue.h(SettingsPanel, { st, catKey: k, meAv: '' }) }))).includes('邀請雲端代理'), k)
})

test('#4341 第 16 項：雲端代理面板已刪——元件檔不在、cloud-invite 只剩共用邏輯、mobile-cloud 只剩離開確認字', () => {
  assert.equal(fs.existsSync(new URL('../../ui/parts/cloud-panel.mjs', import.meta.url)), false)
  const js = read('ui/lib/account/cloud-invite.mjs')
  assert.doesNotMatch(js, /CloudInvitePanel|AsnCloudPanel|COPY_NOTE|INVITE_NOTE|CLOUD_KEY_REPORT/)
  assert.doesNotMatch(read('ui/lib/mobile/mobile-cloud.mjs'), /CLOUD_TEXT/)
  for (const banned of ['localStorage', 'sessionStorage', 'indexedDB', 'console.', 'store_save', 'store(']) assert.ok(!js.includes(banned), `不該出現 ${banned}`)
})
test('接線：前端指令都在 Rust 登錄', () => {
  const tauri = read('ui/lib/core/tauri.mjs')
  const lib = srcModule('lib.rs')
  for (const cmd of ['cloud_agent_create', 'cloud_agent_list', 'cloud_agent_revoke', 'cloud_agent_rename']) {
    assert.ok(tauri.includes(`invoke('${cmd}'`), `${cmd} 前端有呼叫`)
    assert.ok(lib.includes(`cloud_invite::${cmd}`), `${cmd} 有登錄`)
    assert.match(read('src-tauri/src/mailroom/cloud_invite.rs'), new RegExp(`pub async fn ${cmd}\\(`))
  }
  assert.ok(lib.includes('mod cloud_invite;'))
})

test('Rust 端：只用登入憑證（Authorization）呼叫後台三個動作，不帶節點金鑰；說明的網址是官網技能說明', () => {
  const rs = read('src-tauri/src/mailroom/cloud_invite.rs')
  const prod = rustProd(rs)
  for (const a of ['cloud_node_create', 'cloud_node_list', 'cloud_node_revoke', 'cloud_node_rename']) assert.ok(prod.includes(`"${a}"`), a)
  assert.ok(prod.includes('https://relay.myasn.app/skill/asn-cloud-agent.md'))
  const inviteText = /pub fn invite_text\([\s\S]*?\n\}\n/.exec(prod)?.[0] ?? ''
  assert.ok(inviteText.includes('x-relay-key'), '標頭名只出現在給代理的說明文字裡')
  assert.ok(!prod.replace(inviteText, '').includes('x-relay-key') && !prod.includes('Some(&id.key)'), '雲端代理邀請不碰節點金鑰')
})

test('核准無畫面主機：前端指令有登錄；核准流程不碰金鑰', () => {
  assert.ok(read('ui/lib/core/tauri.mjs').includes("invoke('cloud_agent_approve'"))
  assert.ok(srcModule('lib.rs').includes('cloud_invite::cloud_agent_approve'))
  assert.ok(!/\.key\b/.test(read('ui/lib/account/host-approve.mjs')), '核准流程不碰金鑰')
})

test('改名：Rust 端有指令、前端有呼叫', () => {
  assert.ok(read('ui/lib/core/tauri.mjs').includes("invoke('cloud_agent_rename'"))
  assert.ok(srcModule('lib.rs').includes('cloud_invite::cloud_agent_rename'))
})
const fakeScreen = () => {
  const subs = []
  const s = { on: true, visible: () => s.on, onVisibility: fn => { subs.push(fn) }, fire: () => { for (const f of subs) f() } }
  return s
}

test('雲端代理頁：畫面看不到時不讀列表，轉可見補一次', async () => {
  const ticks = []
  let reads = 0
  const screen = fakeScreen()
  const stop = startCloudPoll({ load: async () => { reads++ }, screen, every: fn => { ticks.push(fn); return 7 }, cancel: () => {} })
  await ticks[0]()
  assert.equal(reads, 1, '看得到：照讀')
  screen.on = false
  for (let i = 0; i < 5; i++) await ticks[0]()
  assert.equal(reads, 1, '看不到：過幾輪都不讀')
  screen.on = true
  screen.fire()
  assert.equal(reads, 2, '轉可見：補一次')
  screen.fire()
  assert.equal(reads, 2, '沒有漏掉的輪次就不再補')
  screen.on = false
  await ticks[0]()
  stop()
  screen.on = true
  screen.fire()
  assert.equal(reads, 2, '停掉之後不補')
})

test('雲端代理頁：沒給畫面時照舊每輪都讀', async () => {
  const ticks = []
  let reads = 0
  startCloudPoll({ load: async () => { reads++ }, every: fn => { ticks.push(fn); return 1 }, cancel: () => {} })
  await ticks[0](); await ticks[0]()
  assert.equal(reads, 2)
})

test('電腦設定頁有交畫面', () => {
  const norm = f => read(f).replace(/\s+/g, ' ')
  assert.match(read('ui/lib/settings/settings-panel.mjs'), /startCloudPoll\(\{ load: \(\) => add\.value\.load\(\), screen: props\.screen \}\)/)
  const list = norm('ui/pages/list/list.html')
  assert.equal((list.match(/<settings-panel[^>]*:screen="listScreen"/g) || []).length, 2, '清單頁兩處設定面板都交 listScreen')
  assert.match(read('ui/pages/list/list.js'), /accountAuthApi, listScreen,/)
  assert.match(norm('ui/pages/panel/panel.html'), /<settings-panel[^>]*:screen="pageScreen"/)
})
