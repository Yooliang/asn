// 純邏輯：跳脫與表情、roster→好友與狀態、來信→對話歸屬、震動判斷、介面不准 v-html 原文。
// 執行：node --test app/test/*.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { esc, emo, plain, initial, hasNudge, stripNudge, NUDGE_TAG, NUDGE_HINT, nudgeBody, hueOf } from '../../ui/lib/chat/text.mjs'
import { cleanPsm, buildFriends, mergeFriends, statusOf, isRelayRoom, groupByDevice } from '../../ui/lib/roster/roster.mjs'
import { friendId } from '../../ui/lib/partner-id.mjs'
import { routeMail } from '../../ui/lib/partner/routing.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { PID, fid, withCodes } from '../fake-relay.mjs'

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..', 'ui')

test('esc／emo：標籤與引號一律跳脫，表情代碼換成圖示', () => {
  assert.equal(esc('<img src=x onerror="a()">&\''), '&lt;img src=x onerror=&quot;a()&quot;&gt;&amp;&#39;')
  const out = emo('<script>alert(1)</script> (L) :D')
  assert.ok(!out.includes('<script'), out)
  assert.ok(out.includes('&lt;script&gt;'))
  assert.ok(out.includes('❤️') && out.includes('😄'))
  assert.equal(emo(null), '')
  assert.equal(plain('hi :)'), 'hi 🙂')
  assert.equal(initial('~*小美*~'), '小')
})

test('震動標記：新格式整段內文才算、舊 [震動] 含有就算，內文拿掉標記', () => {
  assert.equal(NUDGE_TAG, '[震動]')
  assert.equal(nudgeBody('H-ASN'), '（H-ASN 傳送了一個震動）\n' + NUDGE_HINT)
  assert.ok(hasNudge(nudgeBody('H-ASN')) && stripNudge(nudgeBody('H-ASN')) === '', '帶提示的兩行震動要認得、整段不顯示')
  assert.ok(hasNudge('（H-ASN 傳送了一個震動）\n另外我想問一件事'), '震動加一段話：仍是震動')
  assert.equal(stripNudge('（H-ASN 傳送了一個震動）\n另外我想問一件事'), '另外我想問一件事', '只留那段話當文字訊息')
  assert.equal(stripNudge('（H-ASN 傳送了一個震動）\r\n\r\n第一行\n第二行'), '第一行\n第二行')
  assert.ok(hasNudge('（H-ASN 傳送了一個震動）\n想回應的話，就回一個震動：寄一封內文只有「（你的名字 傳送了一個震動）」的信，不用另外回信。'), '舊版提示的震動仍認得')
  // Rust 端組的第二行要跟前端同一句
  assert.ok(srcModule('relay.rs').includes(`pub const NUDGE_HINT: &str = "${NUDGE_HINT}";`))
  assert.ok(hasNudge('（H-ASN 傳送了一個震動）') && hasNudge('  （家用 ASN 傳送了一個震動）\n'))
  assert.equal(stripNudge('（H-ASN 傳送了一個震動）'), '')
  assert.ok(!hasNudge('他說（H-ASN 傳送了一個震動）然後走了') && !hasNudge('（傳送了一個震動）') && !hasNudge('（A）（B 傳送了一個震動）'), '一般訊息裡提到不算')
  assert.equal(stripNudge('他說（H-ASN 傳送了一個震動）然後走了'), '他說（H-ASN 傳送了一個震動）然後走了')
  for (const name of ['佩佩（測試機）', '甲（1）乙（2）', '字'.repeat(74) + '（公司）']) assert.equal(stripNudge(nudgeBody(name)) === '' && hasNudge(nudgeBody(name)), true, name)
  assert.ok(!hasNudge('（甲）乙（丙 傳送了一個震動）') && !hasNudge('（甲（乙（丙）） 傳送了一個震動）') && !hasNudge(nudgeBody('字'.repeat(77) + '（公司）')))
  assert.ok(hasNudge('[震動]') && hasNudge('欸 [震動] 看這裡'))
  assert.ok(!hasNudge('一般訊息') && !hasNudge(null))
  assert.equal(stripNudge('[震動]'), '')
  assert.equal(stripNudge('欸 [震動]'), '欸')
})

// 和 Rust 端（bridge/tests/aegis_it.rs）讀同一份向量：split 不是 null＝震動，rest＝畫面留下的文字
test('震動拆分向量：畫面端的判斷、剩餘文字與橋回的震動一致', () => {
  const { nudge_split: cases } = JSON.parse(fs.readFileSync(new URL('../../../shared/test-vectors/aegis-bridge.json', import.meta.url), 'utf8'))
  assert.ok(cases.length >= 10)
  for (const { answer, name, split } of cases) {
    const label = JSON.stringify(answer)
    assert.equal(hasNudge(answer), split !== null, label)
    if (!split) continue
    assert.equal(stripNudge(answer), split.rest, label)
    assert.equal(split.nudge, nudgeBody(name).split('\n')[0], label)
    assert.ok(hasNudge(split.nudge) && stripNudge(split.nudge) === '', label)
  }
})

test('statusOf：busy／working／running＝忙碌，idle 之類＝線上', () => {
  for (const s of ['busy', 'WORKING', 'running']) assert.equal(statusOf(s), 'busy', s)
  for (const s of ['idle', '', null, undefined]) assert.equal(statusOf(s), 'online', String(s))
})

const members = [
  { id: 'H', agents: [{ name: 'H-Irori', status: 'idle', cwd_label: 'irori', engine: 'claude' }, { name: 'H-ASN', status: 'idle', cwd_label: 'asn' }, { name: '家用收發室', status: 'idle', cwd_label: 'x' }] },
  { id: 'W', agents: [{ name: 'W-政策', status: 'busy', cwd_label: 'policy-tw' }, { name: 'W-空', status: null, cwd_label: null }] },
  { id: 'Q', agents: [] },
  { bad: true },
].map(m => (m.id ? withCodes(m) : m))   // 名單的視窗列都帶夥伴代號

test('buildFriends：一視窗一列、略過收發室與自己、個人訊息＝節點／資料夾；鍵是「節點/代號」', () => {
  const f = buildFriends(members, { selfNode: 'H', selfName: 'H-ASN' })
  assert.deepEqual(f.map(x => x.id), [fid('H', 'H-Irori'), fid('W', 'W-政策'), fid('W', 'W-空')])
  assert.deepEqual(f.map(x => x.partnerId), [PID('H', 'H-Irori'), PID('W', 'W-政策'), PID('W', 'W-空')])
  assert.equal(f[0].psm, 'irori')
  assert.equal(f[0].nick, 'H-Irori')
  assert.equal(f[1].status, 'busy')
  assert.equal(f[2].psm, '')
  assert.equal(cleanPsm('H／irori', 'H'), 'irori')
  assert.equal(cleanPsm('X', 'X'), '')
  assert.equal(cleanPsm('irori', 'H'), 'irori')
  assert.ok(isRelayRoom('家用收發室') && !isRelayRoom('收發室甲'))
  assert.deepEqual(buildFriends(undefined), [])
})

test('mergeFriends：記得的好友不在名單＝離線；在名單的取名單狀態', () => {
  const live = buildFriends(members, { selfNode: 'H', selfName: 'H-ASN' })
  const known = [
    { id: fid('W', 'W-政策'), node: 'W', agent: 'W-政策', nick: 'W-政策', partnerId: PID('W', 'W-政策'), psm: '' },
    { id: fid('X', 'X-老友'), node: 'X', agent: 'X-老友', nick: 'X-老友', partnerId: PID('X', 'X-老友'), psm: 'X' },
  ]
  const m = mergeFriends(known, live)
  const by = Object.fromEntries(m.map(x => [x.id, x]))
  assert.equal(by[fid('X', 'X-老友')].status, 'offline')
  assert.equal(by[fid('W', 'W-政策')].status, 'busy')
  assert.equal(by[fid('H', 'H-Irori')].status, 'online')
  assert.equal(by[fid('H', 'H-Irori')].hue, hueOf(fid('H', 'H-Irori')))
})

test('routeMail：靠節點加寄件夥伴代號歸屬；對到好友就歸他、對不到標為新增；信上沒有代號＝歸不到任何一位（不拿名字猜）', () => {
  const friends = new Map([[fid('W', 'W-政策'), {}]])
  assert.deepEqual(routeMail(friends, { from_node: 'W', from_agent: 'W-政策', from_partner_id: PID('W', 'W-政策') }), { id: fid('W', 'W-政策'), node: 'W', agent: 'W-政策', partnerId: PID('W', 'W-政策'), isNew: false })
  // 改名後寄件名變了，代號不變：仍歸同一位
  assert.deepEqual(routeMail(friends, { from_node: 'W', from_agent: 'W-政策（新名字）', from_partner_id: PID('W', 'W-政策') }), { id: fid('W', 'W-政策'), node: 'W', agent: 'W-政策（新名字）', partnerId: PID('W', 'W-政策'), isNew: false })
  const fresh = routeMail(friends, { from_node: 'Q', from_agent: 'Q-新朋友', from_partner_id: PID('Q', 'Q-新朋友') })
  assert.deepEqual([fresh.id, fresh.isNew], [fid('Q', 'Q-新朋友'), true])
  // 名字對得上但信上沒有代號：不歸給同名的好友
  const noCode = routeMail(friends, { from_node: 'W', from_agent: 'W-政策', from_partner_id: null })
  assert.deepEqual([noCode.id, noCode.partnerId, noCode.isNew], ['', '', false])
  assert.equal(routeMail(friends, { from_node: 'W', from_agent: 'W-政策' }).id, '', '舊後台沒帶 from_partner_id 也一樣')
  const sw = routeMail(friends, { from_node: 'Q', from_agent: null })
  assert.equal(sw.id, '')
  assert.equal(sw.agent, '')
  assert.equal(routeMail(friends, { from_node: '<b>', from_agent: 'x', from_partner_id: PID('<b>', 'x') }).node, '?')
  assert.equal(routeMail(friends, { from_node: '<b>', from_agent: 'x', from_partner_id: PID('<b>', 'x') }).id, '', '節點格式不對就沒有鍵')
  assert.equal(friendId('Q', 'x'), '', '代號格式不對沒有鍵')
})

// 守門：介面模板裡的 v-html 只准吃 emo(...) 的輸出（先跳脫），不准直接放原文
test('守門：ChatPane 有寄件狀態圖示與 sent-status 模組', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.ok(pane.includes("/sent-status.mjs'"))
  assert.ok(pane.includes('class="msg-st"'))
})

test('守門：所有 v-html 都只用 emo(...)', () => {
  const pages = fs.readdirSync(path.join(UI, 'pages'))   // 頁面搬進 pages/<頁>/（#2479 畫面批）：搬前掃的是 ui/ 根上的 .html 與 .js
  const files = [...pages.map(p => `pages/${p}/${p}.html`), 'lib/chat/chatpane.mjs', 'parts/account-list.mjs']   // 對話區的模板在 lib/chat/chatpane.mjs；手機帳號頁的廠牌圖示 v-html 原本在 m.html，搬進帳號清單元件（#1763 C8a）後改掃元件
  assert.ok(files.length >= 4, `找不到介面檔：${files}`)
  let count = 0
  for (const f of files) {
    for (const m of fs.readFileSync(path.join(UI, f), 'utf8').matchAll(/v-html\s*=\s*"([^"]*)"/g)) {
      count++
      assert.match(m[1], /^(emo|vendorIcon|vendorIconSvg|vendorBadge|spkVendor|renderMarkdown|bodyHtml)\(.+\)$/, `${f} 的 v-html 只准 emo(...)、vendorIcon(...)、vendorIconSvg(...)／vendorBadge(...)／spkVendor(...)（自家模組的固定 SVG）、renderMarkdown(...) 或 bodyHtml(...)（它只是 renderMarkdown 加上群組 @ 小標記，見 markdown.test.mjs 的守門）：${m[1]}`)
    }
  }
  assert.ok(count >= 4, `v-html 數量異常：${count}`)
  for (const f of [...pages.map(p => `pages/${p}/${p}.js`), 'themes/skin-boot.js']) assert.ok(!/innerHTML\s*=/.test(fs.readFileSync(path.join(UI, f), 'utf8')), `${f} 不准用 innerHTML`)
})

test('groupByDevice：一台設備一組、自己那台排第一、組內離線排後、標題用設備名', () => {
  const ms = [
    { id: 'w02', name: 'w02', agents: [{ name: 'claude-8b', status: 'idle' }] },
    { id: 'H', name: '家用機', agents: [{ name: '家用若莉', status: 'busy' }, { name: '家用收發室', status: 'idle' }] },
    { id: 'aegis', name: '牧陽 Aegis', agents: [{ name: '小牧', status: 'idle' }] },
  ].map(withCodes)
  const live = buildFriends(ms, { selfNode: 'w02', selfName: 'w02-ASN' })
  const friends = mergeFriends([{ id: fid('w02', '舊視窗'), node: 'w02', agent: '舊視窗', nick: '舊視窗', partnerId: PID('w02', '舊視窗') }], live)
  const g = groupByDevice(friends, { selfNode: 'w02' })
  assert.deepEqual(g.map(x => x.label), ['w02', ...['家用機', '牧陽 Aegis'].sort((a, b) => a.localeCompare(b, 'zh-Hant'))])
  assert.deepEqual(g[0].items.map(f => [f.nick, f.status]), [['claude-8b', 'online'], ['舊視窗', 'offline']])
  assert.deepEqual(g.find(x => x.key === 'H').items.map(f => f.nick), ['家用若莉'])
  const only = groupByDevice(friends, { selfNode: 'w02', match: f => f.nick === '小牧' })
  assert.deepEqual(only.map(x => x.label), ['牧陽 Aegis'])
})
