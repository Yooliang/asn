// #2479 C2-2：缺固定編號、沒載入的內建通道舊筆（名單狀態 needs_rebuild）在畫面上要看得出來，而且只開放「移除」。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildFriends, mergeFriends } from '../ui/lib/roster.mjs'
import { MENU_SURFACES, buildPartnerMenu } from '../ui/lib/partner-menu.mjs'
import { friendStatusText, announcesLogin } from '../ui/lib/partner-status.mjs'
import { warnKind } from '../ui/lib/head-tone.mjs'
import { nameplateView, barSlots, callBlock } from '../ui/lib/actionbar.mjs'
import { statusNote } from '../ui/lib/tabs.mjs'
import { MENU_KEYS, infoRows, menuItems } from '../ui/lib/partner-ops.mjs'
import { phoneOpsRows } from '../ui/lib/mobile-ops.mjs'
import { canCallPartner } from '../ui/lib/mobile-call.mjs'

const friendOf = (status, engine = 'grok') => buildFriends([{ id: 'T', name: '甲機', agents: [{ name: '小格', status, engine }] }], { selfNode: 'X', selfName: 'X-ASN' })[0]
const ready = { signedIn: true, loaded: true, supported: true, machines: { T: { online: true, launcher: { profiles: [] } } } }

test('_2479_c2_舊筆的狀態字寫要重新建立_不是狀態不明也不加橫幅', () => {
  const f = friendOf('needs_rebuild')
  assert.equal(f.status, 'needs_rebuild')
  assert.equal(statusNote(f.status), '(要重新建立)')
  assert.equal(nameplateView(f).state, '要重新建立')
  assert.equal(friendStatusText(f), '要重新建立')
  assert.equal(infoRows({ status: 'needs_rebuild' }).find(r => r.label === '狀態')?.value, '要重新建立')
  assert.equal(warnKind(f.status), null, '只放名單條目的狀態字')
  assert.equal(announcesLogin('offline', f.status), false)
})

test('_2479_c2_舊筆的管理項目只開放移除_其餘反灰並說明', () => {
  for (const engine of ['grok', 'gemini', 'acp']) {
    const f = friendOf('needs_rebuild', engine)
    assert.equal(menuItems(friendOf('idle', engine), ready).find(i => i.key === 'info')?.ok, true, `前提：在線的同一類夥伴看得了詳情（${engine}）`)
    const items = menuItems(f, ready)
    assert.deepEqual(items.map(i => i.key), MENU_KEYS)
    assert.deepEqual(items.filter(i => i.ok).map(i => i.key), ['remove'], engine)
    for (const i of items.filter(i => !i.ok)) {
      assert.equal(i.reason, '要重新建立：先「移除」再開新夥伴', i.key)
      assert.ok(i.reason.length <= 20, i.reason)
    }
    assert.deepEqual(phoneOpsRows(items, f).filter(i => i.ok).map(i => i.key), ['remove'])
  }
})

test('_2479_c2_舊筆的移除照舊要那台電腦開放遠端管理', () => {
  const closed = { ...ready, machines: { T: { online: true, launcher: null } } }
  const remove = menuItems(friendOf('needs_rebuild'), closed).find(i => i.key === 'remove')
  assert.equal(remove?.ok, false)
  assert.match(remove.reason, /沒有開放遠端管理/)
})

test('_2479_c2_寫在agents_json的舊筆移除反灰_整句說明不截斷_電腦與手機一樣', () => {
  const row = removable => ({ name: '小格', status: 'needs_rebuild', engine: 'gemini', ...(removable === undefined ? {} : { removable }) })
  const one = removable => buildFriends([{ id: 'T', name: '甲機', agents: [row(removable)] }], { selfNode: 'X', selfName: 'X-ASN' })[0]
  assert.equal(menuItems(one(undefined), ready).find(i => i.key === 'remove')?.ok, true, '前提：名單沒帶 removable 的舊筆可以移除')
  const f = one(false)
  const why = '這一筆寫在 agents.json，請改那個檔'
  const items = menuItems(f, ready)
  assert.deepEqual(items.filter(i => i.ok).map(i => i.key), [])
  assert.deepEqual([...new Set(items.map(i => i.reason))], [why])
  for (const surface of MENU_SURFACES) {
    const menu = buildPartnerMenu(f, ready, surface)
    const remove = menu.find(i => i.key === 'p:remove' || i.key === 'remove')
    assert.equal(remove?.ok, false, surface)
    assert.equal(remove.reason, why, surface)
  }
  // 記住的舊值不能蓋掉新名單：補上固定編號、改進名冊後又能移除
  const merged = mergeFriends([f], [one(undefined)]).find(x => x.id === f.id)
  assert.equal(merged?.removable, true)
})

test('_2479_c2_舊筆不能通話_大按鈕列只剩管理可按', () => {
  const f = friendOf('needs_rebuild')
  assert.equal(callBlock(friendOf('idle'), { hasVoice: true }), '', '前提：在線可以通話')
  assert.equal(callBlock(f, { hasVoice: true }), '要重新建立，不能通話')
  assert.equal(canCallPartner(friendOf('idle')), true)
  assert.equal(canCallPartner(f), false)
  const slots = barSlots(f, { selfNode: 'X', api: {}, callable: true, ops: ready, manageCount: 1 })
  assert.deepEqual(slots.filter(s => s.ok).map(s => s.key), ['manage'])
  assert.ok(slots.filter(s => !s.ok).every(s => s.reason), '每個反灰的格子都有原因')
})

test('_2479_c2_範本的每個工作者都有固定編號_彼此不同', () => {
  const ex = JSON.parse(readFileSync(new URL('../../shared/agents.example.json', import.meta.url), 'utf8'))
  assert.ok(ex.workers.length >= 3, '前提：讀得到範本的工作者')
  const ids = ex.workers.map(w => w.worker_id)
  assert.ok(ids.every(id => typeof id === 'string' && id.trim()), JSON.stringify(ids))
  assert.equal(new Set(ids).size, ids.length)
  assert.match(ex._說明, /worker_id/)
})
