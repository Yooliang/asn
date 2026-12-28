// #2871：邀請建的雲端代理（節點種類 other、machine 寫「雲端代理」、視窗引擎是 claude 或 agent）要被夥伴選單、大按鈕、名單保留離線、手機管理列認成雲端代理。
// 原本只有引擎寫 cloud 的才算：claude 的會出「⋯」與灰色喚醒、原因叫使用者去電腦設定（雲端代理沒有電腦）；agent 的原因寫成「引擎尚未驗證」。
// 夥伴一律從名單成員（線上真實形狀）走 buildFriends 產生，不手寫 cloudNode。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { keepsOfflineForWake } from '../../ui/lib/core/core.mjs'
import { restoredFriendOf, savedFriendOf } from '../../ui/lib/core/saved-friend.mjs'
import { barSlots, wakeButtonView } from '../../ui/lib/chat/actionbar.mjs'
import { phoneOpsRows } from '../../ui/lib/mobile/mobile-ops.mjs'
import { MENU_KEYS, REASON, isManageable, menuItems, partnerEngine } from '../../ui/lib/partner/partner-ops.mjs'
import { buildFriends, CLOUD_AGENT_MACHINE } from '../../ui/lib/roster/roster.mjs'
import { PID } from '../fake-relay.mjs'

const agent = (node, name, engine, online) => ({ name, partner_id: PID(node, name), status: 'idle', cwd_label: '', engine, kind: 'window', ...(online ? {} : { online: false }) })
const member = (id, machine, kind, agents, offline = []) => ({ id, name: '某節點', kind, machine, agents, offline_agents: offline })
// 雲端代理沒有電腦版 ASN：名單查得到的電腦設定裡沒有它，所以 machines 是空的；自己電腦的對照組沒有給設定也是同樣的環境
const ctx = { signedIn: true, loaded: true, supported: true, machines: {}, asn: {} }
const cloudFriend = (engine, online) => buildFriends([member('C', CLOUD_AGENT_MACHINE, 'other', online ? [agent('C', '小雲', engine, true)] : [], online ? [] : [agent('C', '小雲', engine, false)])], { selfNode: 'P', selfName: '' })[0]
const ownFriend = online => buildFriends([member('H', 'Windows 11', 'claude', online ? [agent('H', '小克', 'claude', true)] : [], online ? [] : [agent('H', '小克', 'claude', false)])], { selfNode: 'P', selfName: '' })[0]
const SHAPES = [['claude', true], ['claude', false], ['agent', true], ['agent', false]]
const label = (engine, online) => `引擎 ${engine}、${online ? '在線' : '離線'}`

test('雲端代理（引擎 claude 或 agent、在線或離線）：認成雲端，沒有「⋯」，每一項灰、原因是白話的「這是雲端代理…」', () => {
  for (const [engine, online] of SHAPES) {
    const f = cloudFriend(engine, online)
    assert.equal(f.cloudNode, true, `前提：名單成員轉成 cloudNode（${label(engine, online)}）`)
    assert.equal(partnerEngine(f), 'cloud', label(engine, online))
    assert.equal(isManageable(f, ctx), false, `不顯示「⋯」（${label(engine, online)}）`)
    const items = menuItems(f, ctx)
    assert.deepEqual(items.map(i => i.key), MENU_KEYS, '項目固定不變')
    assert.ok(items.every(i => !i.ok && i.reason === REASON.cloud), `每一項都灰、原因是雲端代理（${label(engine, online)}）：${JSON.stringify(items.map(i => i.reason))}`)
  }
  assert.equal(REASON.cloud, '這是雲端代理，在雲端執行，沒有電腦上的視窗可以管理')
  assert.doesNotMatch(REASON.cloud, /claude|agent|grok|cloudNode|引擎/i, '畫面文案不放引擎名與內部欄位名（ui-copy）')
})

test('雲端代理離線：沒有灰色的「喚醒」大按鈕、名單也不為了喚醒保留離線列', () => {
  for (const engine of ['claude', 'agent']) {
    const f = cloudFriend(engine, false)
    assert.equal(f.status, 'offline', '前提：離線')
    assert.equal(wakeButtonView(f, ctx).show, false, `沒有喚醒鈕（引擎 ${engine}）`)
    assert.equal(keepsOfflineForWake(f), false, `不為喚醒保留離線列（引擎 ${engine}）`)
  }
})

test('手機版：雲端代理沒有任何管理項目可列（原本引擎 claude 的會列出一排灰色項目）', () => {
  for (const [engine, online] of SHAPES) {
    const f = cloudFriend(engine, online)
    assert.deepEqual(phoneOpsRows(menuItems(f, ctx), f).map(i => i.key), [], label(engine, online))
  }
})

test('電腦版大按鈕列：雲端代理不出現「喚醒」、也不出現可按的管理項', () => {
  for (const [engine, online] of SHAPES) {
    const f = cloudFriend(engine, online)
    const slots = barSlots(f, { manageCount: menuItems(f, ctx).filter(i => i.ok).length })
    assert.ok(!slots.some(s => /喚醒/.test(String(s.label))), `沒有喚醒（${label(engine, online)}）：${JSON.stringify(slots.map(s => s.label))}`)
    assert.ok(slots.filter(s => s.key === 'manage').every(s => s.ok === false), `管理鈕是灰的（${label(engine, online)}）`)
  }
})

test('存檔還原的雲端代理（冷啟動、名單還沒回來）一樣是雲端：存了 cloudNode 就認得', () => {
  for (const [engine, online] of SHAPES) {
    const restored = { ...restoredFriendOf(JSON.parse(JSON.stringify(savedFriendOf({ ...cloudFriend(engine, online), known: true })))), status: 'offline' }
    assert.equal(restored.cloudNode, true, '前提：存檔帶回 cloudNode')
    assert.equal(partnerEngine(restored), 'cloud', label(engine, online))
    assert.equal(keepsOfflineForWake(restored), false, label(engine, online))
  }
})

test('對照：自己電腦上的 Claude 視窗（沒有 cloudNode）完全照舊——有「⋯」、離線有灰色喚醒、名單保留離線列', () => {
  const on = ownFriend(true), off = ownFriend(false)
  assert.equal('cloudNode' in on || 'cloudNode' in off, false, '前提：一般機器沒有 cloudNode')
  assert.equal(partnerEngine(on), 'claude')
  assert.equal(isManageable(on, ctx), true)
  assert.notEqual(menuItems(off, ctx).find(i => i.key === 'resume').reason, REASON.cloud)
  const w = wakeButtonView(off, ctx)
  assert.deepEqual([w.show, w.ok], [true, false], '離線：喚醒鈕出現（這個環境查不到電腦設定所以灰）')
  assert.equal(keepsOfflineForWake(off), true)
  assert.ok(phoneOpsRows(menuItems(off, ctx), off).length > 0, '手機照樣列出管理項目')
})

test('cloudNode 只有布林 true 才算雲端：字串 "true"、1、false 都不算（一般視窗不被誤判）', () => {
  const base = ownFriend(true)
  for (const v of ['true', 1, 'yes', false, null, undefined]) assert.equal(partnerEngine({ ...base, cloudNode: v }), 'claude', String(v))
  assert.equal(partnerEngine({ ...base, cloudNode: true }), 'cloud')
})
