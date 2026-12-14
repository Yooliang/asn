// 封存夥伴：名單轉換、「已封存」群組、選單項目、送出與錯誤文字，以及接線守門（電腦版右鍵、手機「⋯」、Rust 指令只在對的清單、簽章）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ARCHIVE_GROUP_KEY, activeFriends, archiveHeading, archiveMenuItem, archivedFriends, archivedGroup, buildArchiveRequest, isGroupCollapsed, manageItems, runArchive, withArchivedGroup } from '../../ui/lib/partner/archive.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { groupHeading } from '../../ui/lib/roster/tabs.mjs'
import { rosterGroups } from '../../ui/lib/mobile/mobile.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { PID, fid } from '../fake-relay.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const FIXED = ['info', 'rename', 'model', 'close', 'handover', 'resume', 'restart', 'remove', 'archive']   // 選單固定項目與順序
// 好友的對話鍵＝節點/夥伴代號（#2479）；名單上的好友一定有代號，封存只認代號
const F = (node, agent, o = {}) => ({ id: fid(node, agent), partnerId: PID(node, agent), node, agent, nick: agent, device: '家用機', status: 'online', engine: 'claude', ...o })
const P = (agent, o = {}) => ({ name: agent, partner_id: PID('H', agent), ...o })   // 後台名單的一位成員（帶代號）

test('名單轉換：後台的 archived 旗標變成 friend.archived；沒帶（舊後台）＝沒封存；離線成員也一樣；沒有代號的不列', () => {
  const members = [{ id: 'H', name: '家用機', agents: [P('小文', { archived: true }), P('小武'), { name: '沒代號', archived: true }], offline_agents: [P('小離', { archived: true }), P('小舊', { archived: false }), { name: '沒代號離線', archived: true }] }]
  const out = Object.fromEntries(buildFriends(members).map(f => [f.agent, f]))
  assert.deepEqual([out['小文'].archived, out['小武'].archived, out['小離'].archived, out['小舊'].archived], [true, false, true, false])
  assert.equal(out['小文'].partnerId, PID('H', '小文'))
  assert.equal(out['小文'].id, fid('H', '小文'), '鍵是節點/代號')
  assert.equal(out['小離'].status, 'offline')
  assert.deepEqual(Object.keys(out).sort(), ['小文', '小武', '小離', '小舊'].sort(), '沒有代號的（在線與離線）都不列成好友')
})

test('封存與改名去重並存：同夥伴代號的舊名離線列只留一筆，且封存旗標跟著留下的那筆', () => {
  const OLD = PID('H', '新名')   // 同一位：先叫舊名、現在叫新名，代號不變
  const members = [{ id: 'H', name: '家用機', agents: [{ name: '新名', partner_id: OLD, archived: true }], offline_agents: [{ name: '舊名', partner_id: OLD, archived: true }, P('別位', { archived: false })] }]
  const f = buildFriends(members)
  assert.deepEqual(f.map(x => [x.agent, x.archived]).sort(), [['別位', false], ['新名', true]])
})

test('分流與群組：名單不含已封存；底部一個「已封存」群組，沒有已封存就沒有群組', () => {
  const list = [F('H', '甲'), F('H', '乙', { archived: true }), F('H', '丙', { archived: true, status: 'offline' }), F('H', '丁', { archived: false })]
  assert.deepEqual(activeFriends(list).map(f => f.agent), ['甲', '丁'], '保持原順序')
  assert.deepEqual(archivedFriends(list).map(f => f.agent), ['乙', '丙'])
  assert.equal(archivedGroup(activeFriends(list)), null)
  const groups = withArchivedGroup(rosterGroups(activeFriends(list), { selfNode: 'P' }), archivedFriends(list))
  assert.equal(groups.length, 2)
  assert.deepEqual(groups[0].items.map(f => f.agent), ['丁', '甲'], '一般名單沒有已封存的（照名字排）')
  const g = groups.at(-1)
  assert.deepEqual([g.key, g.kind, g.items.map(f => f.agent)], [ARCHIVE_GROUP_KEY, 'archived', ['乙', '丙']], '離線的排在後面')
  assert.equal(groupHeading(g), '已封存（2）')
  assert.equal(archiveHeading(0), '已封存（0）')
  assert.equal(withArchivedGroup([], []).length, 0)
})

test('收合：已封存群組預設收合，其他預設展開；使用者展開後照使用者的', () => {
  assert.equal(isGroupCollapsed({}, ARCHIVE_GROUP_KEY), true)
  assert.equal(isGroupCollapsed({}, 'H'), false)
  assert.equal(isGroupCollapsed({ [ARCHIVE_GROUP_KEY]: false }, ARCHIVE_GROUP_KEY), false)
  assert.equal(isGroupCollapsed({ H: true }, 'H'), true)
})

test('選單：能管理的視窗最後一項是「封存」（已封存的是「取消封存」）；離線也有；不需要電腦在線或開放；人、手機、收發室沒有', () => {
  const ctx = { machines: { H: { online: true, launcher: null } }, loaded: true, signedIn: true }
  const on = manageItems(F('H', '小文'), ctx)
  assert.deepEqual(on.map(i => i.key), FIXED)
  assert.equal(on.at(-1).label, '封存')
  const off = manageItems(F('H', '小離', { status: 'offline' }), { ...ctx, machines: {} })
  assert.deepEqual(off.map(i => i.key), FIXED, '離線也是同一套項目')
  assert.deepEqual(off.filter(i => i.ok).map(i => i.key), ['archive'], '電腦不在線：喚醒反灰，封存仍可用')
  assert.equal(off.at(-1).ok, true, '電腦不在線也能封存')
  const codex = manageItems(F('H', '小碼', { status: 'offline', engine: 'codex' }), ctx)
  assert.deepEqual(codex.map(i => i.key), FIXED)
  assert.deepEqual(codex.filter(i => i.ok).map(i => i.key), ['archive'], '不能喚醒的離線夥伴也能封存')
  const un = manageItems(F('H', '小文', { archived: true }), ctx)
  assert.deepEqual([un.at(-1).key, un.at(-1).label], ['unarchive', '取消封存'])
  assert.deepEqual(manageItems(F('P', '手機'), { ...ctx, nonWindowNodes: ['P'] }), [])
  assert.deepEqual(manageItems(F('H', '家用收發室'), ctx), [])
  assert.deepEqual(manageItems(F('H', 'X', { room: true }), ctx), [])
  assert.equal(archiveMenuItem(F('H', 'a'), { signedIn: false }).ok, false)
  assert.match(archiveMenuItem(F('H', 'a'), { signedIn: false }).reason, /登入/)
  assert.equal(archiveMenuItem(F('H', 'a'), { supported: false }).ok, false)
})

test('送出：內容只含節點、夥伴代號與旗標（不送名字）；成功與失敗都是純中文，不露節點與夥伴代號；沒有代號的不送', async () => {
  assert.deepEqual(buildArchiveRequest(F('H', '小文'), true), { node: 'H', partner_id: PID('H', '小文'), archived: true })
  assert.deepEqual(buildArchiveRequest(F('H', '小文'), false), { node: 'H', partner_id: PID('H', '小文'), archived: false })
  assert.equal('name' in buildArchiveRequest(F('H', '小文'), true), false, '認人只送代號，不送名字')
  const seen = []
  const ok = await runArchive({ partnerArchive: async b => { seen.push(b); return { ok: true, archived: true } } }, F('H', '小文'), true)
  assert.equal(ok.ok, true); assert.match(ok.text, /已封存/); assert.doesNotMatch(ok.text, /p_[0-9a-f]{20}|\bH\b/)
  assert.deepEqual(seen, [{ node: 'H', partner_id: PID('H', '小文'), archived: true }])
  const noCode = []
  const unreg = await runArchive({ partnerArchive: async b => { noCode.push(b); return { ok: true } } }, F('H', '小文', { partnerId: undefined }), true)
  assert.deepEqual([unreg.ok, unreg.text], [false, '這個視窗剛開不久，等它準備好才能封存'], '還沒有代號：防線回說剛開不久（與選單反灰同一句，#2742）')
  assert.deepEqual(noCode, [], '沒有代號就不送出')
  assert.match((await runArchive({ partnerArchive: async () => ({ ok: true }) }, F('H', 'a'), false)).text, /取消封存/)
  const bad = async msg => await runArchive({ partnerArchive: async () => { throw new Error(msg) } }, F('H', 'a'), true)
  assert.match((await bad('尚未登入，無法封存夥伴')).text, /登入/)
  assert.doesNotMatch((await bad('partner_archive HTTP 404 not_found')).text, /不用封存/, "沒有本機封存可用時也不說像成功的「不用封存」")
  assert.match((await bad('partner_archive HTTP 404')).text, /更新/, '舊後台沒有這個動作仍是請更新')
  assert.match((await bad('partner_archive HTTP 403 protected')).text, /ASN 通知/)
  assert.match((await bad('partner_archive 連線失敗：timeout')).text, /網路/)
  const none = await runArchive({}, F('H', 'a'), true)
  assert.deepEqual([none.ok, /更新/.test(none.text)], [false, true], '沒有這個介面（舊版）')
})

test('封存失敗：畫面講白話，後台給的原文與錯誤內容寫進記錄（不准只換白話就把原文丟掉）', async () => {
  const lines = []
  const real = console.warn
  console.warn = (...a) => lines.push(a)
  try {
    const thrown = await runArchive({ partnerArchive: async () => { throw new Error('partner_archive HTTP 502 upstream_down') } }, F('H', 'a'), true)
    const refused = await runArchive({ partnerArchive: async () => ({ ok: false, error: 'db_locked_by_other', status: 409 }) }, F('H', 'b'), false)
    assert.equal(thrown.ok, false); assert.doesNotMatch(thrown.text, /502|upstream_down/, '畫面不露原文')
    assert.deepEqual([refused.ok, refused.text], [false, '封存失敗，請稍後再試'])
    assert.equal(lines.length, 2)
    assert.equal(lines[0][0], '[ASN]'); assert.match(lines[0].slice(1).join(' '), /封存失敗：a.*HTTP 502 upstream_down/)
    assert.equal(lines[1][0], '[ASN]'); assert.match(lines[1].slice(1).join(' '), /封存（取消）失敗：b.*db_locked_by_other.*409/)
  } finally { console.warn = real }
})

test('接線：電腦版右鍵與手機「⋯」只用 manageItems；已封存另成群組；取消封存有入口；介面名單與 Rust 指令', () => {
  const list = jsSource('ui/pages/list/list.js'), lhtml = read('ui/pages/list/list.html'), m = jsSource('ui/pages/m/m.js'), mhtml = read('ui/pages/m/m.html')
  assert.match(list, /rosterShownGroups\(activeFriends\(friendsAct\.value\), o\)/, '電腦版名單只放沒封存的')
  assert.match(list, /withArchivedGroup\(injectPendingGroups\(/)
  assert.match(list, /collapsed = reactive\(\{ \[ARCHIVE_GROUP_KEY\]: true \}\)/, '已封存預設收合')
  assert.match(list, /it\.key === 'archive' \|\| it\.key === 'unarchive'\) \{ void setArchived\(f, it\.key === 'archive'\)/)
  assert.match(read('ui/lib/partner/partner-menu.mjs'), /const NO_DOTS = \['close', 'archive', 'unarchive', 'resume'\]/, '封存與取消封存不加刪節號（直接執行；右鍵與「管理」共用 buildPartnerMenu，#1559）')
  assert.match(list, /partnerMenuItems\(buddyMenuFriend\.value/)
  assert.match(m, /rosterGroups\(activeFriends\(friends\.value\), o\)/, '手機名單只放沒封存的')
  assert.match(m, /collapsed = reactive\(\{ \[ARCHIVE_GROUP_KEY\]: true \}\)/)
  assert.match(m, /op === 'archive' \|\| op === 'unarchive'\) \{ if \(fourthNav\.backOnce\(\)\) void setArchived\(opsFriend\.value, op === 'archive'\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /partnerArchive: body => invoke\('relay_partner_archive', \{ body \}\)/)
  assert.match(read('ui/lib/core/tauri.mjs'), /partnerArchive: body => call\('android_partner_archive', \{ body \}\)/)   // 指令名在出口（#2106 ⑩）
  assert.match(m, /partnerOps: opsTransport \} = transportsFor\(capsAndroid\)/)
  for (const f of [lhtml, mhtml, read('ui/lib/partner/archive.mjs')]) assert.doesNotMatch(f, /archive[^>]*\{\{\s*c\.(node|partnerId)/, '不顯示節點與夥伴 ID')
})

test('守門：Rust 指令——電腦版只在電腦清單、手機只在手機清單；都走本人簽章，沒憑證在打後台之前就回錯；後台只對簽章動作讀簽章', () => {
  const lib = srcModule('lib.rs'), rs = read('src-tauri/src/android/android.rs'), relay = srcModule('relay.rs')
  assert.match(lib, /#\[cfg\(desktop\)\]\n#\[tauri::command\]\nasync fn relay_partner_archive\([^)]*\) -> Result<Value, String> \{\n    let r = relay_of\(&app\)\?;\n    let token = account::signing_token\(&auth\)\.await;\n    let res = r\.partner_archive_signed\(&body, token\.as_deref\(\)\)\.await;/, '先 relay_of、再 signing_token、再呼叫簽章封存')
  const archiveFn = /async fn relay_partner_archive\([^)]*\) -> Result<Value, String> \{[\s\S]*?\n\}\n/.exec(lib)[0]
  assert.match(archiveFn, /if res\.is_ok\(\) \{[\s\S]*?bridge::known::request_archive_refresh\(\);[\s\S]*?\}\n    res\n\}/, '封存成功才請收發室立刻重查封存名單，回傳值照原樣給畫面')
  const d = /#\[cfg\(desktop\)\]\n\s*let builder = builder\s*\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)
  const mob = /#\[cfg\(not\(desktop\)\)\]\n\s*let builder = builder\.invoke_handler\(tauri::generate_handler!\[([\s\S]*?)\]\);/.exec(lib)
  assert.match(d[1], /\brelay_partner_archive\b/); assert.doesNotMatch(d[1], /android_partner_archive/)
  assert.match(mob[1], /android::android_partner_archive/); assert.doesNotMatch(mob[1], /\brelay_partner_archive\b/, '電腦端指令不能進手機清單')
  assert.match(relay, /pub async fn partner_archive_signed[\s\S]*?ok_or_else\(\|\| crate::err_code::signed_out\("無法封存夥伴"\)\)\?;[\s\S]*?api_signed\("partner_archive"/)
  assert.match(read('../supabase/functions/relay/index.ts'), /action === "partner_archive"\) \? await signedUserId/)
})

test('守門：m.js 裡 watch 的來源只能取用「已經定義」的變數（來源函式會立刻執行；放在 const 之前會踩到初始化前取用，整個監看失效）', () => {
  const lines = jsSource('ui/pages/m/m.js').split('\n')
  const declAt = name => lines.findIndex(l => new RegExp(`^\\s*const ${name}\\b`).test(l))
  let checked = 0
  lines.forEach((l, i) => {
    if (!/^\s*watch\(\[/.test(l)) return
    const src = l.slice(0, l.indexOf('], ') + 1)   // 只看來源陣列
    for (const m of src.matchAll(/\b(\w+)\.value\b/g)) {
      const d = declAt(m[1])
      if (d < 0) continue
      checked++
      assert.ok(d < i, `watch（第 ${i + 1} 行）用到 ${m[1]}，但它在第 ${d + 1} 行才定義`)
    }
  })
  assert.ok(checked >= 1, '至少檢查到 acct')
  assert.ok(lines.some(l => /^\s*watch\(\[\(\) => friends\.value\.length, \(\) => acct\.value\.signed_in\]/.test(l)), '補最後一句話的 watch 還在')
})

test('選單項目固定：每種 AI 夥伴都是同一套同一個順序，只有「能用的」不同（雲端代理與 Codex 只剩封存可用）', () => {
  const ctx = { machines: { H: { online: true, launcher: { profiles: [] } } }, loaded: true, signedIn: true }
  const keys = f => manageItems(f, ctx).map(i => i.key)
  const okKeys = f => manageItems(f, ctx).filter(i => i.ok).map(i => i.key)
  const UNARCH = FIXED.map(k => (k === 'archive' ? 'unarchive' : k))
  assert.deepEqual(keys(F('G', 'Grok', { engine: 'grok', kind: 'grok' })), FIXED)
  assert.deepEqual(okKeys(F('G', 'Grok', { engine: 'grok', kind: 'grok' })), ['archive'])
  assert.deepEqual(keys(F('G', 'Grok', { engine: 'cloud', archived: true })), UNARCH)
  assert.deepEqual(okKeys(F('G', 'Grok', { engine: 'claude', kind: 'cloud-agent' })), ['archive'])
  assert.deepEqual(keys(F('H', 'Gemini', { engine: 'gemini' })), FIXED)
  assert.deepEqual(okKeys(F('H', 'Gemini', { engine: 'gemini' })), ['info', 'rename', 'model', 'close', 'handover', 'restart', 'remove', 'archive'])
  assert.deepEqual(okKeys(F('H', 'Gemini', { engine: 'agy' })), ['info', 'rename', 'model', 'close', 'handover', 'restart', 'remove', 'archive'])
  assert.deepEqual(okKeys(F('H', 'Gemini', { engine: 'gemini', status: 'stopped' })), ['info', 'restart', 'remove', 'archive'], '已停止的工作者：詳情、重開、移除（0.2 B3）')
  assert.deepEqual(okKeys(F('H', 'Gemini', { engine: 'gemini', status: 'offline' })), ['archive'], '離線的 ACP 工作者只能封存')
  assert.deepEqual(okKeys(F('H', '小碼', { engine: 'codex' })), ['archive'])
  assert.deepEqual(keys(F('H', '小文')), FIXED)
  assert.deepEqual(okKeys(F('H', '小文')), ['info', 'rename', 'model', 'close', 'handover', 'archive'])
  for (const f of [F('G', 'Grok', { engine: 'grok' }), F('H', 'Gemini', { engine: 'gemini' }), F('H', '小碼', { engine: 'codex' }), F('H', '小文'), F('H', '小離', { status: 'offline' })])
    for (const i of manageItems(f, ctx)) assert.equal(Boolean(i.reason), !i.ok, `${f.agent} ${i.key}：反灰一定有說明，能用一定沒有`)
  assert.deepEqual(keys(F('P', '手機', { kind: 'phone' })), [], '手機不是 AI 夥伴')
  assert.deepEqual(keys(F('H', '家用收發室', { engine: 'gemini' })), [])
})
