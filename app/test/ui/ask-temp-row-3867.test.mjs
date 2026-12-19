import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { renderToString } from 'vue/server-renderer'
import { askFor, boxView, pendingAskRow } from '../../ui/lib/notice/ask-box.mjs'
import { POLL_MS, normalizeList } from '../../ui/lib/notice/perm-ask.mjs'
import { createDeskAskApi } from '../../ui/lib/notice/desk-ask-api.mjs'
import { pendingFriend, withLaunchId } from '../../ui/lib/partner/partner.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { flush, fakes, remoteRow, start } from '../helpers/desk-ask-rig.mjs'

const LAUNCH = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeef'
const read = p => fs.readFileSync(new URL('../../' + p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const temp = (node = 'w', launchId = LAUNCH) => {
  const row = pendingFriend({ node, device: '辦公室', name: '小戊', profileId: 'claude', mode: 'window', t0: 1 })
  return launchId ? withLaunchId([row], row.id, launchId)[0] : row
}
const windowRow = (over = {}) => remoteRow({
  partner_id: null, window_name: '小戊', launch_id: LAUNCH, ask_kind: 'window',
  prompt_text: 'Do you trust the files in this folder?', options: [{ n: 1, label: '是' }], ...over,
})
const listOf = (...rows) => normalizeList({ requests: rows })

test('#3867 清單留下開窗編號；格式不對的丟掉', () => {
  assert.equal(listOf(windowRow())[0].launchId, LAUNCH)
  assert.equal(listOf(windowRow({ launch_id: 'abc' }))[0].launchId, '')
  assert.equal(listOf(remoteRow())[0].launchId, '')
})

test('#3867 暫時列只認開窗編號加那台電腦，兩邊都沒編號不算同一筆', () => {
  assert.equal(askFor(listOf(windowRow()), temp())?.launchId, LAUNCH)
  assert.equal(askFor(listOf(windowRow({ launch_id: OTHER })), temp()), null)
  assert.equal(askFor(listOf(windowRow({ node: 'x' })), temp()), null)
  assert.equal(askFor(listOf(windowRow()), temp('w', '')), null)
  assert.equal(askFor(listOf(windowRow({ launch_id: null })), temp('w', '')), null)
})

test('#3867 掛開窗編號只改那一列，原本的列不被改到', () => {
  const a = pendingFriend({ node: 'w', name: '甲', t0: 1 }), b = pendingFriend({ node: 'w', name: '乙', t0: 2 })
  const next = withLaunchId([a, b], b.id, LAUNCH)
  assert.deepEqual([next[0], next[1].launchId, b.launchId], [a, LAUNCH, undefined])
})

test('#3867 暫時列沒有請求不出框（狀態字寫著信任資料夾也一樣），有請求才出可按的框', () => {
  const friend = { ...temp(), psm: STUCK_SCREENS.find(s => s.code === 'trust').label }
  assert.equal(boxView({ friend }), null)
  const [cur] = listOf(windowRow())
  assert.equal(boxView({ friend, ask: { cur, result: null, waiting: false } })?.mode, 'choose')
})

test('#3867 看著別台暫時列時問後台，只留那一扇開窗的', async () => {
  const f = fakes()
  f.world.requests = [windowRow(), windowRow({ id: OTHER, launch_id: OTHER }), remoteRow()]
  const api = createDeskAskApi({ friend: () => temp(), selfNode: () => 'me', local: f.local, remote: f.remote })
  const rows = normalizeList(await api.permReqList())
  assert.deepEqual(rows.map(r => r.launchId), [LAUNCH])
  assert.equal(f.seen.listed, 1)
})

test('#3867 還沒拿到開窗編號、或這台自己的暫時列，不問後台', async () => {
  for (const friend of [temp('w', ''), temp('me')]) {
    const f = fakes()
    f.world.requests = [windowRow({ node: friend.node })]
    const api = createDeskAskApi({ friend: () => friend, selfNode: () => 'me', local: f.local, remote: f.remote })
    assert.deepEqual((await api.permReqList()).requests, [])
    assert.deepEqual([f.seen.listed, f.seen.offered.length], [0, 0])
  }
})

test('#3867 對話裡出框，按下去送後台', async t => {
  const a = start(t, { friend: temp() })
  a.world.requests = [windowRow()]
  await a.tick(POLL_MS)
  await flush()
  assert.equal(a.ask.askBox.value?.mode, 'choose')
  await a.tick(2_000)
  a.ask.askBody.value.acts.press({ n: 1, hold: false })
  await flush()
  assert.equal(a.seen.decided.length, 1)
  assert.equal(a.seen.decided[0].choiceN, 1)
})

test('#3867 開窗中的窗格放得下對話裡的框', async () => {
  const Vue = globalThis.Vue ?? await import('vue')
  const { OpenWaitPane } = await import('../../ui/lib/term/open-wait-pane.mjs')
  const view = { show: true, label: '開啟中', button: '', note: '' }
  const pane = { ...OpenWaitPane, props: [], setup: () => ({ friend: temp(), view, open: false, blocked: '', remote: true, plain: s => s }) }
  const html = await renderToString(Vue.createSSRApp({ render: () => Vue.h(pane, null, { default: () => [Vue.h('i', { class: 'ask-slot' })] }) }))
  assert.match(html, /class="ask-slot"/)
  assert.match(read('ui/lib/chat/chatpane/template.mjs').split('\n')[1], /<slot name="msgs-tail"><asn-ask-box [^\n]*?<\/asn-ask-box><\/slot><\/open-wait-pane>/)
})

test('#3867 清單頁接線：正在看的那位含暫時列、開窗回來掛上編號', () => {
  assert.match(read('ui/pages/list/use-desk-ask.mjs'), /\?\?\s*rows\(\)\.find\(f => f\.id === ui\.active\)/)
  assert.match(read('ui/pages/list/ads-terms.mjs'), /launchPending\.value = withLaunchId\(launchPending\.value, pend\.id, r\.id\)/)
})

test('#3867 電腦版回報看得懂沒進名單視窗的框', () => {
  assert.match(read('src-tauri/src/lib/term_cmds.rs'), /set_caps_source\(perm_remote::ASK_SHOW_CAP, std::sync::Arc::new\(perm_remote::show_caps\)\)/)
  assert.match(read('src-tauri/src/view/ask_show_cap.rs'), /ASK_SHOW_CAP: &str = "ask_show"/)
})

test('#3867 暫時列掛框：沒點開也挑那一列，正在看它、這台自己的、還沒拿到開窗編號的不挑', () => {
  const row = temp(), own = temp('me'), noId = temp('w', '')
  assert.equal(pendingAskRow([row], 'me'), row)
  assert.equal(pendingAskRow([row], 'me', 'other-chat'), row)
  assert.equal(pendingAskRow([row], 'me', row.id), null)
  assert.equal(pendingAskRow([own, noId], 'me'), null)
  assert.equal(pendingAskRow([], 'me'), null)
  assert.equal(pendingAskRow(null, 'me'), null)
})

test('#3867 暫時列掛框接線：第二份現成詢問只追暫時列，框掛在那一列下面、長按選單不搶按住', () => {
  assert.match(read('ui/pages/list/use-desk-ask.mjs'), /rowAskPicker\(\{ rows, selfNode: \(\) => selfNode, viewingId: \(\) => viewing\(\)\?\.id \?\? '', boxOn: \(\) => rowAsk\?\.boxOn\(\) \?\? '', remote: permAskApi \}\)/)
  assert.match(read('ui/pages/list/use-desk-ask.mjs'), /friend: picker\.friend, friends: rows,[\s\S]*remote: picker\.remote,/)
  assert.match(read('ui/pages/list/list.js'), /rowAskBox: deskAsk\.rowAskBox, rowAskBody: deskAsk\.rowAskBody/)
  assert.match(read('ui/pages/list/list.html'), /<asn-ask-box v-if="c\.pending && rowAskBox && rowAskBody && rowAskBody\.ask\.friendId === c\.id" :box="rowAskBox" :body="rowAskBody" @pointerdown\.stop @contextmenu\.stop><\/asn-ask-box>/)
})

test('#3867 轉正前後框接得上：暫時列按了同意，「已同意」那一行帶到正式那一位的對話', async t => {
  const { createPendingRecordCarry, pendingHandover } = await import('../../ui/lib/launch/open-wait.mjs')
  const row = temp()
  const a = start(t, { friend: row })
  a.world.requests = [windowRow({ options_full: [{ n: 1, label: 'Yes', kind: 'allow_once' }] })]
  await a.tick(POLL_MS)
  await flush()
  assert.equal(a.ask.askBox.value?.mode, 'choose')
  await a.tick(2_000)
  a.ask.askBody.value.acts.press({ n: 1, hold: false })
  await flush()
  a.world.recent = [{ id: a.world.requests[0].id, status: 'done' }]
  await a.tick(2_000)
  await flush()
  assert.deepEqual(a.said, [{ text: '已同意', friendId: row.id, record: true }])
  const carry = createPendingRecordCarry()
  const delivered = []
  const deliver = (id, e) => delivered.push({ id, text: e.text })
  for (const e of a.said) carry.hold(e.friendId, e)
  assert.deepEqual(delivered, [], '還沒轉正前不寫進任何人的對話')
  const formal = { id: 'w/p_' + '3'.repeat(20), node: 'w', agent: '小戊', nick: '小戊', partnerId: 'p_' + '3'.repeat(20), status: 'online' }
  const [hand] = pendingHandover([row], [], [formal])
  assert.deepEqual(hand, { from: row.id, to: formal.id })
  for (const e of carry.handover(hand.from, hand.to)) deliver(hand.to, e)
  assert.deepEqual(delivered, [{ id: formal.id, text: '已同意' }])
  assert.equal(carry.movedTo(row.id), formal.id, '結果晚到、轉正後才寫的那一行也要認得去正式那一位')
  assert.deepEqual(carry.handover(row.id, formal.id), [], '同一列不重複帶')
})

test('#3867 暫時列開不起來就收掉留著的那一行，不寫進別人的對話', async () => {
  const { createPendingRecordCarry } = await import('../../ui/lib/launch/open-wait.mjs')
  const carry = createPendingRecordCarry()
  carry.hold('pending:w:1', { text: '已同意' })
  assert.deepEqual(carry.handover('pending:w:1', null), [])
  assert.equal(carry.movedTo('pending:w:1'), '')
})

test('#3867 清單頁接線：暫時列的記錄先留著、轉正交接時送進正式那一位，分開視窗的記錄也走同一條', () => {
  const src = read('ui/pages/list/chat-open.mjs')
  assert.match(src, /for \(const e of pendingRecords\.handover\(from, to\)\) core\.addBarRecord\(to, e\.text, e\.rid, e\.look\)/)
  assert.match(src, /pendingRows\.value\.some\(p => p\.id === e\?\.friendId\)/)
  assert.match(src, /else if \(c\.op === 'bar-record'\) addBarRecord\(/)
  assert.match(src, /const to = pendingRecords\.movedTo\(e\?\.friendId\)\n  if \(to\) return core\.addBarRecord\(to, e\?\.text, e\?\.rid, e\?\.look\)/, '轉正後才到的那一行改送正式那一位')
})

test('#3867 「已轉去誰」表有上限，超過丟最舊那列', async () => {
  const { createPendingRecordCarry } = await import('../../ui/lib/launch/open-wait.mjs')
  const carry = createPendingRecordCarry(2)
  carry.handover('pending:w:1', 'w/a')
  carry.handover('pending:w:2', 'w/b')
  carry.handover('pending:w:3', 'w/c')
  assert.equal(carry.movedTo('pending:w:1'), '', '最舊那列被丟掉')
  assert.equal(carry.movedTo('pending:w:2'), 'w/b')
  assert.equal(carry.movedTo('pending:w:3'), 'w/c')
})
