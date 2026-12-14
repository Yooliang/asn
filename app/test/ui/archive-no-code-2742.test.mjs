// #2742：沒有夥伴代號的列（電腦版名單的「啟動中」暫時列），選單的「封存」要反灰並說白話原因，不能按了才被告知。
// 封存記在帳號層、認人只認代號，沒有代號就封存不了；原因句子電腦與手機同一句（四個入口都從 manageItems 來）。
// 還原驗證：archive.mjs 的 archiveMenuItem 拿掉「沒有代號」那一行 → 前三支變紅；把 runArchive 的防線句改回別句 → 最後一支變紅。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { archiveMenuItem, archiveNoCodeText, manageItems, runArchive } from '../../ui/lib/partner/archive.mjs'
import { MENU_SURFACES, buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { machinesByNode } from '../../ui/lib/mobile/mobile-launch.mjs'
import { PID } from '../fake-relay.mjs'

const MACH = machinesByNode({ machines: [{ node: 'H', launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:\\Github\\asn'] }, online: true }] })
const ctx = { machines: MACH, loaded: true, signedIn: true }
const SENTENCE = '這個視窗剛開不久，等它準備好才能封存'
// 沒有代號的列：用真的「啟動中」產生器；有代號的列：用真的後台名單轉換（buildFriends）
const FRESH = (extra = {}) => ({ ...pendingFriend({ node: 'H', device: '設備H', name: '新視窗', profileId: 'claude', mode: 'new', launchDisplay: 'foreground', t0: 1 }), ...extra })
const CODED = () => buildFriends([{ id: 'H', name: '設備H', agents: [{ name: '小文', partner_id: PID('H', '小文') }] }], { selfNode: 'P', selfName: '' })[0]
const archiveOf = (friend, c = ctx) => manageItems(friend, c).find(i => i.key === 'archive')

test('#2742 沒有代號的列：選單的「封存」反灰，原因是白話句，說了怎麼辦、不叫人重新整理', () => {
  const f = FRESH()
  assert.equal(f.partnerId, undefined, '前提：真的啟動中那一列沒有代號')
  const it = archiveOf(f)
  assert.deepEqual([it.ok, it.reason], [false, SENTENCE])
  assert.equal(archiveNoCodeText('archive'), SENTENCE)
  assert.match(it.reason, /等它準備好/, '說了能做什麼：等它準備好')
  assert.doesNotMatch(it.reason, /再按一次|稍後再|重新整理|p_[0-9a-f]|\.json|[A-Za-z]{3,}|登記|代號|編號|名單/)
  assert.ok(it.reason.length <= 20, '20 字內：右鍵、「管理」、「更多」的縮短不會動到它')
})

test('#2742 四個入口（電腦右鍵、Aero 管理、更多、手機「⋯」）的「封存」同一句、都反灰', () => {
  for (const s of MENU_SURFACES) {
    const row = buildPartnerMenu(FRESH(), ctx, s, { slots: {} }).find(i => i.key === 'archive' || i.key === 'p:archive')
    assert.ok(row, `${s} 有封存這一項`)
    assert.deepEqual([row.ok, row.reason], [false, SENTENCE], s)
  }
})

test('#2742 有代號的列封存仍可按；條件的先後：沒登入、後台不支援時先講那些，不是這一句', () => {
  const coded = CODED()
  assert.ok(coded.partnerId, '前提：真的名單轉出來的列有代號')
  assert.deepEqual([archiveOf(coded).ok, archiveOf(coded).reason], [true, ''])
  assert.match(archiveMenuItem(FRESH(), { signedIn: false }).reason, /登入/)
  assert.match(archiveMenuItem(FRESH(), { supported: false }).reason, /更新/)
  const un = archiveMenuItem(FRESH({ archived: true }), ctx)
  assert.deepEqual([un.key, un.ok, un.reason], ['unarchive', false, '這個視窗剛開不久，等它準備好才能取消封存'])
})

test('#2742 執行端防線：反灰擋不住時（沒有代號）不送請求，回同一句，不寫「再按一次」', async () => {
  const calls = []
  const api = { partnerArchive: async b => { calls.push(b); return { ok: true } } }
  const r = await runArchive(api, FRESH(), true)
  assert.deepEqual(r, { ok: false, text: SENTENCE })
  assert.deepEqual(calls, [], '沒有代號就不打後台')
  assert.doesNotMatch(r.text, /再按一次|重試|稍後再|重新整理/)
  const back = await runArchive(api, FRESH(), false)   // 取消封存方向
  assert.deepEqual(back, { ok: false, text: '這個視窗剛開不久，等它準備好才能取消封存' })
  assert.deepEqual(calls, [], '取消封存方向也不打後台')
})
