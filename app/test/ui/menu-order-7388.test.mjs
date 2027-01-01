import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { barSlots, managePanelItems, moreMenuItems, opsMenuItems, partnerMenuItems } from '../../ui/lib/chat/actionbar.mjs'
import { arrangeMenu, buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { MENU_GROUPS, MENU_KEYS, sharedWhy } from '../../ui/lib/partner/partner-ops.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const F = (agent, o = {}) => ({ id: `P/${agent}`, partnerId: 'p_00000000000000007388', node: 'P', agent, nick: agent, device: '家用機', status: 'online', engine: 'claude', ...o })
const ctx = { machines: { P: { online: true, launcher: { profiles: [{ id: 'claude' }], cwd_allow: ['D:/x'] } } }, loaded: true, signedIn: true, checking: false, authError: '', loadError: '' }
const FRIENDS = {
  'Claude 在線': F('a'), 'Claude 離線': F('b', { status: 'offline' }),
  '內建通道在線': F('c', { engine: 'gemini' }), '內建通道離線': F('d', { engine: 'gemini', status: 'offline' }),
  'Pi': F('p', { engine: 'pi' }), 'Codex': F('f', { engine: 'codex' }), '雲端代理': F('g', { engine: 'grok', kind: 'grok' }),
  '已封存': F('h', { archived: true }),
}
const STANDARD = ['interrupt', 'resume', 'restart', '|', 'model', 'info', 'note', 'rename', 'handover', 'new_chat', '|', 'close', 'archive', 'unarchive']
const bare = k => String(k).replace(/^p:/, '')
const drawn = rows => rows.flatMap(r => (r.sep ? ['|', bare(r.key)] : [bare(r.key)]))
const isPartnerRow = r => STANDARD.includes(bare(r.key))
const rightClick = f => ['pin', 'open', ...drawn(arrangeMenu([...(barSlots(f, { selfNode: 'P', ops: ctx }).length ? [{ key: 'model', ok: true }] : []), ...partnerMenuItems(f, ctx)], { afterChat: true }))]
const more = f => {
  const slots = Object.fromEntries(barSlots(f, { selfNode: 'P', api: true, callable: true, ops: ctx, subagents: true, tasks: true }).map(s => [s.key, s]))
  return moreMenuItems(f, { ops: ctx, selfNode: 'P', slots, subLabel: '子代理' })
}
const inStandard = seq => {
  const at = seq.filter(k => k !== '|').map(k => STANDARD.indexOf(k))
  return at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1]))
}
const lineOk = seq => seq[0] !== '|' && seq.at(-1) !== '|' && !seq.some((k, i) => k === '|' && seq[i + 1] === '|')
const groupsCut = seq => seq.join(' ').split(' | ').every(part => new Set(part.split(' ').map(k => STANDARD.slice(0, STANDARD.indexOf(k)).filter(x => x === '|').length)).size === 1)

test('標準順序：先做事（停下這一輪、喚醒、重開）｜再調整（切換模型、詳情、改名、換班接手、開新對話）｜最後收掉（關閉視窗，封存接在後面）', () => {
  assert.deepEqual(MENU_GROUPS, [['interrupt', 'resume', 'restart'], ['model', 'info', 'rename', 'handover', 'new_chat'], ['close']])
  assert.deepEqual(MENU_KEYS, MENU_GROUPS.flat())
})

test('四個入口、每一種夥伴：都照標準順序，組與組之間一條線，整組沒項目就不留線', () => {
  for (const [name, f] of Object.entries(FRIENDS)) {
    const views = {
      管理: drawn(managePanelItems(f, ctx, [])),
      更多: drawn(more(f).filter(isPartnerRow)),
      手機: drawn(buildPartnerMenu(f, ctx, 'phone')),
    }
    for (const [where, seq] of Object.entries(views)) {
      assert.ok(seq.length, `${name} ${where} 有項目`)
      assert.ok(inStandard(seq), `${name} ${where} 順序：${seq}`)
      assert.ok(lineOk(seq), `${name} ${where} 分隔線：${seq}`)
      assert.ok(groupsCut(seq), `${name} ${where} 組與組之間要有線：${seq}`)
    }
    const right = rightClick(f)
    assert.ok(inStandard(right.slice(2)), `${name} 右鍵順序：${right}`)
    assert.ok(lineOk(right), `${name} 右鍵分隔線：${right}`)
  }
})

test('實際畫出來的樣子：在線、離線、內建通道、Codex', () => {
  assert.equal(rightClick(FRIENDS['Claude 在線']).join(' '), 'pin open | model info note rename handover | close archive')
  assert.equal(rightClick(FRIENDS['Claude 離線']).join(' '), 'pin open resume | model info note rename handover | close archive', '喚醒跟釘選、開啟對話同一組，中間不加線')
  assert.equal(rightClick(FRIENDS['內建通道在線']).join(' '), 'pin open restart | model info note rename handover new_chat | close archive')
  assert.equal(drawn(arrangeMenu(partnerMenuItems(FRIENDS.Codex, ctx), { afterChat: true })).join(' '), '| note | archive', '只剩固定提醒與封存：跟上面的釘選、開啟對話隔開')
  assert.equal(drawn(managePanelItems(FRIENDS['Claude 在線'], ctx, opsMenuItems(FRIENDS['Claude 在線']))).join(' '), 'info note rename handover | close archive | invite')
  assert.equal(drawn(buildPartnerMenu(FRIENDS['Claude 離線'], ctx, 'phone')).join(' '), 'resume | model info note rename handover | close archive')
  assert.equal(drawn(more(FRIENDS['Claude 離線'])).join(' '), 'resume | model info note rename handover | close archive | invite | call subs tasks')
  assert.equal(drawn(more(FRIENDS.Codex)).slice(0, 5).join(' '), 'note | archive | invite')
})

test('arrangeMenu：亂序進來也排成標準順序，不改動傳進來的列，同一份原因的收合照舊', () => {
  const rows = ['archive', 'close', 'p:rename', 'model', 'restart', 'p:resume'].map(key => ({ key, ok: false, reason: '夥伴離線' }))
  const before = structuredClone(rows)
  assert.equal(drawn(arrangeMenu(rows)).join(' '), 'resume restart | model rename | close archive')
  assert.deepEqual(rows, before)
  assert.deepEqual(arrangeMenu([]), [])
  assert.deepEqual(sharedWhy(arrangeMenu(rows)).rows.filter(r => r.sep).map(r => r.key), ['model', 'close'], '收合原因不會弄丟分隔線')
})

test('接線：名單右鍵與手機「⋯」真的畫出分隔線，右鍵的切換模型跟其他項目同一個迴圈', () => {
  const html = read('ui/pages/list/list.html'), phone = read('ui/parts/phone-frame.mjs')
  assert.match(jsSource('ui/pages/list/list.js'), /buddyMenuView = computed\(\(\) => sharedWhy\(arrangeMenu\(\[[\s\S]*?\], \{ afterChat: true \}\)\)\)/)
  const menu = html.slice(html.indexOf('@click="buddyMenuOpenChat"'), html.indexOf('room-menu'))
  assert.match(menu, /<template v-for="it in buddyMenuView\.rows" :key="it\.key">\s*<li class="ab-sep" v-if="it\.sep" role="separator"><\/li>\s*<li v-if="it\.key === 'model'"/)
  assert.equal(menu.split('v-for="it in').length - 1, 1, '右鍵的夥伴項目只有一個迴圈')
  assert.match(phone, /<template v-for="i in view\.rows" :key="i\.key"><div class="ab-sep" v-if="i\.sep" role="separator"><\/div>/)
  assert.match(phone, /<div class="ab-sep" v-if="view\.rows\.length && view\.groups\.length" role="separator"><\/div>/)
})
