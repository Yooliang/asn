import test from 'node:test'
import assert from 'node:assert/strict'
import { BOX_TEXT, askFor, barFor, boxView, plateWaiting, recordText, waitsChoice } from '../../ui/lib/notice/ask-box.mjs'
import { normalizeList } from '../../ui/lib/notice/perm-ask.mjs'
import { HELD_LABELS } from '../../ui/lib/notice/held.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { PID } from '../fake-relay.mjs'

const ID = '11111111-2222-3333-4444-555555555555'
const NOW = Date.parse('2026-11-05T00:00:00Z')
const row = o => ({ id: ID, node: 'Q', partner_id: PID('Q', 'demo'), window_name: 'demo', prompt_text: 'Do you want?\nrm x', complete: true, options: [{ n: 1, label: 'Yes' }, { n: 3, label: 'No' }], body_hash: 'a'.repeat(64), expires_at: '2026-11-05T00:10:00Z', ...o })
const list = (...r) => normalizeList({ requests: r }, () => '辦公室', NOW)
const friend = o => ({ id: 'f1', partnerId: PID('Q', 'demo'), node: 'Q', nick: 'demo', device: '辦公室', status: 'idle', psm: '', ...o })
const label = code => STUCK_SCREENS.find(s => s.code === code).label
const state = o => ({ cur: null, result: null, waiting: false, ...o })
const [REQ] = list(row())

test('清單：記下哪台、哪位夥伴問的；代號格式不對或舊電腦沒帶的是空字串', () => {
  assert.equal(REQ.node, 'Q')
  assert.equal(REQ.partnerId, PID('Q', 'demo'))
  assert.equal(list(row({ partner_id: undefined }))[0].partnerId, '')
  assert.equal(list(row({ partner_id: 'demo' }))[0].partnerId, '', '名字不能當代號')
  assert.equal(list(row({ node: 7 }))[0].node, '')
})

test('認請求只認夥伴代號＋那台電腦，不拿名字比', () => {
  const rows = list(row())
  assert.equal(askFor(rows, friend()), rows[0])
  assert.equal(askFor(rows, friend({ node: 'R' })), null, '別台的同一位')
  assert.equal(askFor(rows, friend({ partnerId: PID('Q', '別人'), nick: 'demo' })), null, '名字一樣、代號不同')
  assert.equal(askFor(list(row({ partner_id: undefined })), friend()), null, '沒帶代號的認不出來，手機不顯示')
  assert.equal(askFor(rows, friend({ partnerId: '' })), null)
  assert.equal(askFor(rows, friend({ room: true })), null)
  assert.equal(askFor(rows, null), null)
})

test('頂端那一條：認得出是哪位的先出（最早的）；正在看的那位不算；沒有就沒有', () => {
  const other = friend({ id: 'f2', partnerId: PID('Q', '小工'), nick: '小工' })
  const rows = list(
    row({ id: '11111111-2222-3333-4444-555555555550', partner_id: undefined, window_name: '舊窗' }),   // 認不出是哪位：排後面
    row({ partner_id: PID('Q', '小工'), window_name: '小工' }),
    row({ id: '11111111-2222-3333-4444-555555555556' }),
  )
  assert.deepEqual(barFor(rows, [friend(), other]), { friendId: 'f2', text: '小工 等待選擇' }, '清單照建立時間排，先最早的')
  assert.deepEqual(barFor(rows, [friend(), other], 'f2'), { friendId: 'f1', text: 'demo 等待選擇' }, '正在看的那位已經在框裡')
  assert.equal(barFor([], [friend()]), null)
  assert.equal(barFor(list(row()), [friend()], 'f1'), null)
})

test('頂端那一條：認不出是哪位的也要講出來——沒帶代號、名單對不到、代號對但電腦不對；點不進去', () => {
  const lost = { friendId: '', text: '舊窗 等待選擇，請到「辦公室」選擇' }
  const bare = list(row({ partner_id: undefined, window_name: '舊窗' }))
  assert.deepEqual(barFor(bare, [friend()]), lost, '沒帶代號')
  assert.deepEqual(barFor(bare, []), lost, '名單是空的')
  assert.deepEqual(barFor(list(row({ partner_id: PID('Q', '別人'), window_name: '舊窗' })), [friend()]), lost, '代號在名單上找不到')
  assert.deepEqual(barFor(list(row({ node: 'Z', window_name: '舊窗' })), [friend()]), lost, '代號相同、不是那台')
  assert.deepEqual(barFor([...list(row()), ...bare], [friend()], 'f1'), lost, '能點的那位正在看著：另一筆還是要講')
  assert.equal(barFor(list(row({ partner_id: undefined, window_name: '' })), [])?.text, '夥伴 等待選擇，請到「辦公室」選擇', '連視窗名都沒有')
})

test('頂端那一條：代號查得到、但手機名單不列的（ASN 自己的視窗、併掉的舊列、收發室）也當認不出', () => {
  const text = '舊窗 等待選擇，請到「辦公室」選擇'
  const rows = list(row({ window_name: '舊窗' }))
  assert.equal(barFor(rows, [friend({ engine: 'asn' })]).friendId, '')
  assert.equal(barFor(rows, [friend({ mergedInto: 'notice' })]).text, text)
  // 真的名單組法：名字是收發室結尾的視窗根本不會變成好友
  const members = [{ id: 'Q', name: '辦公室', agents: [{ name: '辦公室收發室', status: 'idle', partner_id: PID('Q', '辦公室收發室') }] }]
  const friends = buildFriends(members)
  assert.equal(friends.length, 0, '前提：收發室不列')
  assert.deepEqual(barFor(list(row({ partner_id: PID('Q', '辦公室收發室'), window_name: '辦公室收發室' })), friends), { friendId: '', text: '辦公室收發室 等待選擇，請到「辦公室」選擇' })
})

test('名單上看得出停著等人選：固定句或第一次開啟的確認；登入、額度在等、離線、群組不算', () => {
  for (const code of ['permission', 'trust', 'bypass_warning', 'usage_menu', 'other_account', 'plan_approval', 'question', 'question_view', 'held_message', 'attention', 'switch_model']) {
    assert.equal(waitsChoice(friend({ psm: `背景工作 1 件・${label(code)}` })), true, code)
  }
  for (const code of ['login', 'usage_limit']) assert.equal(waitsChoice(friend({ psm: label(code) })), false, code)
  assert.equal(waitsChoice(friend({ awaiting: true })), true)
  assert.equal(waitsChoice(friend({ psm: '背景工作 3 件' })), false)
  assert.equal(waitsChoice(friend({ psm: label('permission'), status: 'offline' })), false)
  assert.equal(waitsChoice(friend({ psm: label('permission'), room: true })), false)
})

test('有請求：框裡給選項，名字下寫「等待選擇」；開得了終端才給「查看完整畫面」', () => {
  const v = boxView({ friend: friend(), ask: state({ cur: REQ }), canOpen: true })
  assert.deepEqual(v, { mode: 'choose', tone: 'normal', title: 'demo 等待選擇', headLine: '等待選擇', open: '', openOff: false, see: '查看完整畫面', away: '' })
  assert.equal(boxView({ friend: friend(), ask: state({ cur: REQ }), canOpen: false }).see, '')
  // 送出後等電腦回：框還在，名字下那行回到原本的
  assert.equal(boxView({ friend: friend(), ask: state({ cur: REQ, waiting: true }) }).headLine, '')
})

test('認不出選項：只給「開啟終端選擇」，沒有可按的選項；開不了終端就寫請到那台', () => {
  const stuck = friend({ psm: label('trust') })
  assert.deepEqual(boxView({ friend: stuck, canOpen: true }), { mode: 'open', tone: 'danger', title: 'demo 等待選擇', headLine: '等待選擇', open: '開啟終端選擇', openOff: false, see: '', away: '' })
  assert.deepEqual(boxView({ friend: stuck, canOpen: false }), { mode: 'away', tone: 'danger', title: 'demo 等待選擇', headLine: '', open: '', openOff: false, see: '', away: '請到「辦公室」選擇' })
  assert.equal(boxView({ friend: friend({ psm: label('trust'), device: '' }) }).away, '請到「那台電腦」選擇')
  // 只能看不能按的請求（多選、一次多題：沒有選項）一樣不放按鈕
  const [viewOnly] = list(row({ options: [] }))
  assert.equal(boxView({ friend: stuck, ask: state({ cur: viewOnly }), canOpen: true }).mode, 'open')
})

test('不該出框：沒在等、剛按過、群組、沒開對話；電腦那邊處理掉只剩一行結果', () => {
  assert.equal(boxView({ friend: friend() }), null)
  assert.equal(boxView({ friend: friend({ psm: label('trust') }), quiet: true }), null, '剛按過不跟著冒出「開啟終端選擇」')
  assert.equal(boxView({ friend: friend({ room: true }), ask: state({ cur: REQ }) }), null)
  assert.equal(boxView({ friend: null }), null)
  const done = boxView({ friend: friend(), ask: state({ cur: REQ, result: { ok: true, text: 'x', auto: true } }), canOpen: true })
  assert.deepEqual([done.mode, done.headLine, done.open, done.see], ['done', '', '', ''])
})

test('雲端夥伴等待、沒請求內容：不給開啟終端、也不寫請到那台，改寫直接打字回覆（#4774）', () => {
  const [cloud] = buildFriends([{ id: 'Q', name: '雲端代理', kind: 'cloud', agents: [{ name: 'demo', status: 'waiting', partner_id: PID('Q', 'demo'), detail: '等你回答：要選哪個' }] }])
  const reply = { mode: 'reply', tone: 'normal', title: 'demo 等待選擇', headLine: '', open: '', openOff: false, see: '', away: '在等你回覆，直接在下面打字回他' }
  assert.deepEqual(boxView({ friend: cloud, canOpen: true }), reply)
  assert.deepEqual(boxView({ friend: cloud, canOpen: false }), reply)
  const [viewOnly] = list(row({ options: [] }))
  assert.equal(boxView({ friend: cloud, ask: state({ cur: viewOnly }), canOpen: true }).mode, 'reply')
  assert.equal(boxView({ friend: cloud, ask: state({ cur: REQ }), canOpen: false }).mode, 'choose')
})

test('現代外觀名牌：只換狀態那一段', () => {
  const plate = { name: 'demo', machine: '辦公室', state: '工作中', sub: '辦公室・工作中', busy: true, aria: 'demo，辦公室・工作中' }
  assert.deepEqual(plateWaiting(plate, '等待選擇'), { ...plate, state: '等待選擇', sub: '辦公室・等待選擇', busy: false, aria: 'demo，辦公室・等待選擇' })
  assert.equal(plateWaiting(plate, ''), plate)
  assert.equal(plateWaiting(null, '等待選擇'), null)
})

test('按過之後的那一行：不抄選項原文（那是終端畫面抄的，可能帶指令內容）', () => {
  const ok = { ok: true, text: '電腦已經送出你的選擇' }
  const full = [{ n: 1, label: 'Yes', kind: 'allow_once' }, { n: 2, label: "Yes, and don't ask again for rm secret.key", kind: 'allow_always' }, { n: 3, label: 'No', kind: 'deny' }, { n: 4, label: 'Edit secret.key', kind: 'other' }]
  const [cur] = list(row({ options_full: full, risk: { codes: [] } }))
  assert.equal(recordText(cur, 1, ok), BOX_TEXT.allowed)
  assert.equal(recordText(cur, 2, ok), BOX_TEXT.allowedAlways)
  assert.equal(recordText(cur, 3, ok), BOX_TEXT.denied)
  assert.equal(recordText(cur, 4, ok), '已選擇第 4 項')
  assert.equal(recordText(REQ, 1, ok), '已選擇第 1 項', '舊電腦的兩顆也不抄字')
  // 外來訊息那兩顆的字是 ASN 自己固定的，可以寫
  const [held] = list(row({ options: HELD_LABELS.map((l, i) => ({ n: i + 1, label: l })) }))
  assert.equal(recordText(held, 2, ok), '已選擇「放行這一則」')
  assert.equal(recordText(cur, 1, { ok: false, text: '沒有送出' }), '沒有送出', '沒送成寫原因，不能寫成已同意')
  assert.equal(recordText(cur, 1, null), '')
  // 敏感畫面每一項都是「要按住」的種類：離開、停止、花錢那些不能寫成已同意
  const [trust] = list(row({ options_full: [{ n: 1, label: 'Yes, I trust this folder', kind: 'allow_always' }, { n: 2, label: 'No, exit', kind: 'allow_always' }], risk: { codes: [] } }))
  assert.equal(recordText(trust, 1, ok), BOX_TEXT.allowedAlways)
  assert.equal(recordText(trust, 2, ok), '已選擇第 2 項')
  // 計畫核准的兩個同意：「逐一確認」那一項之後改檔還是會問
  const [plan] = list(row({ options_full: [{ n: 1, label: 'Yes, and use auto mode', kind: 'allow_always' }, { n: 2, label: 'Yes, manually approve edits', kind: 'allow_always' }], risk: { codes: [] } }))
  assert.equal(recordText(plan, 1, ok), BOX_TEXT.allowedAlways)
  assert.equal(recordText(plan, 2, ok), BOX_TEXT.allowed)
})

test('#4813 從別台看：問到之前鈕灰著、寫在確認；自己開的視窗不給鈕、說明做得到的事；ASN 開的與問不到照舊', () => {
  const stuck = friend({ psm: label('trust') })
  const view = origin => boxView({ friend: stuck, canOpen: true, origin })
  assert.deepEqual([view('pending').mode, view('pending').open, view('pending').openOff, view('pending').away], ['open', '開啟終端選擇', true, '正在確認這個視窗能不能在這裡選…'])
  const own = view('own')
  assert.deepEqual([own.mode, own.open, own.openOff, own.headLine], ['away', '', false, ''])
  assert.equal(own.away, '這個視窗不是從 ASN 開的，請到「辦公室」選擇。關掉後改從 ASN 打開，之後就能在這裡選')
  for (const o of ['asn', 'unknown', '']) assert.deepEqual([view(o).mode, view(o).open, view(o).openOff], ['open', '開啟終端選擇', false], o)
  assert.equal(boxView({ friend: stuck, canOpen: false, origin: 'own' }).away, '請到「辦公室」選擇')
})

test('#4813 選項已經傳過來的框不看這個答案', () => {
  for (const origin of ['pending', 'own']) {
    const v = boxView({ friend: friend(), ask: state({ cur: REQ }), canOpen: true, origin })
    assert.deepEqual([v.mode, v.see, v.away, v.openOff], ['choose', '查看完整畫面', '', false], origin)
  }
})
