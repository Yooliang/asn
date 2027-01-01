import { test } from 'node:test'
import assert from 'node:assert/strict'
import { managePanelItems, partnerMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { MENU_SURFACES, buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { MENU_KEYS, opNeverWorks, partnerEngine } from '../../ui/lib/partner/partner-ops.mjs'

const F = (agent, o = {}) => ({ id: `P/${agent}`, partnerId: 'p_00000000000000006857', node: 'P', agent, nick: agent, device: '家用機', status: 'online', engine: 'claude', ...o })
const ctx = { machines: { P: { online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] } } }, loaded: true, signedIn: true, checking: false, authError: '', loadError: '' }
const NEVER = {
  '雲端代理（grok）': F('e', { engine: 'grok', kind: 'grok' }),
  '雲端代理（邀請建的）': F('k', { engine: 'claude', cloudNode: true }),
  'Codex': F('f', { engine: 'codex' }),
  'Codex 離線': F('g', { engine: 'codex', status: 'offline' }),
}
const menus = f => ({
  右鍵: partnerMenuItems(f, ctx),
  管理: managePanelItems(f, ctx, []),
  ...Object.fromEntries(MENU_SURFACES.map(s => [s, buildPartnerMenu(f, ctx, s)])),
})
const bare = k => String(k).replace(/^p:/, '')

test('#6857 雲端代理與 Codex：右鍵、「管理」、手機「⋯」、對話「⋯」都沒有灰掉的項目，雲端代理只剩封存、Codex 只剩固定提醒與封存', () => {
  for (const [name, f] of Object.entries(NEVER)) {
    for (const [where, items] of Object.entries(menus(f))) {
      assert.deepEqual(items.filter(i => i.ok === false).map(i => i.key), [], `${name} ${where}`)
      assert.deepEqual(items.map(i => bare(i.key)), partnerEngine(f) === 'cloud' ? ['archive'] : ['note', 'archive'], `${name} ${where}`)
    }
  }
})

test('#6857 三處選單吃同一份判斷：雲端代理與其他引擎的管理項目一律不列，其他夥伴不受影響', () => {
  for (const f of Object.values(NEVER)) for (const k of MENU_KEYS) assert.equal(opNeverWorks(k, f), true, k)
  for (const f of [F('a'), F('p', { engine: 'pi' }), F('q', { engine: 'gemini' })]) for (const k of MENU_KEYS) assert.equal(opNeverWorks(k, f), false, `${f.engine} ${k}`)
  assert.equal(opNeverWorks('archive', NEVER.Codex), false, '封存照舊列')
})

test('#6857 一般夥伴照舊：在線 Claude 四處都還有詳情、改名、關閉視窗、換班接手；離線 Claude 照舊列灰字（喚醒後能用）', () => {
  for (const [where, items] of Object.entries(menus(F('a')))) {
    const keys = items.map(i => bare(i.key))
    for (const k of ['info', 'rename', 'close', 'handover', 'archive']) assert.ok(keys.includes(k), `${where} 少了 ${k}：${keys}`)
  }
  const off = partnerMenuItems(F('c', { status: 'offline' }), ctx)
  assert.ok(off.some(i => i.key === 'p:rename' && i.ok === false), '離線的一般夥伴改名維持灰字')
})

test('#6857 本機程序條目不算在內：終端機裡的 codex 照舊走「只能顯示」那一套，不被這張拿掉', () => {
  const fg = F('codex #4321（前景）', { kind: 'process', engine: 'codex', partnerId: '' })
  for (const k of MENU_KEYS) assert.equal(opNeverWorks(k, fg), false, k)
})
