// 詢問框分紅黃（#3087）、選項只出現一次（#3088）、名單右側的大手（#3090）。
// 畫面文字照電腦端送出的樣子（src-tauri/src/launch/claude_screen 的 permission_text／phone_text 與它們的測試樣本）
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { boxView, splitOptions, waitTone } from '../../ui/lib/notice/ask-box.mjs'
import { DANGER_SCREENS, askTone, decideArgs, normalizeList, optionsView } from '../../ui/lib/notice/perm-ask.mjs'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { AWAITING_DETAIL } from '../../ui/lib/partner/awaiting.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { PID } from '../fake-relay.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const ID = '11111111-2222-3333-4444-555555555555'
const NOW = Date.parse('2026-11-05T00:00:00Z')
const row = o => ({ id: ID, node: 'Q', partner_id: PID('Q', 'demo'), window_name: 'demo', prompt_text: 'Do you want?', complete: true, options: [], body_hash: 'a'.repeat(64), expires_at: '2026-11-05T00:10:00Z', ...o })
const req = o => normalizeList({ requests: [row(o)] }, () => '辦公室', NOW)[0]
const friend = o => ({ id: 'f1', partnerId: PID('Q', 'demo'), node: 'Q', nick: 'demo', device: '辦公室', status: 'idle', psm: '', ...o })
const label = code => STUCK_SCREENS.find(s => s.code === code).label
const opt = (n, l, kind) => ({ n, label: l, kind })

const PERMISSION = [opt(1, 'Yes', 'allow_once'), opt(2, "Yes, and don't ask again", 'allow_always'), opt(3, 'No', 'deny')]
const TRUST = [opt(1, 'Yes, I trust this folder', 'allow_always'), opt(2, 'No, exit', 'allow_always')]
const USAGE = [opt(1, 'Stop and wait', 'other'), opt(2, 'Upgrade your plan', 'allow_always')]
const permReq = o => req({ options_full: PERMISSION, risk: { codes: [] }, ...o })

test('#3087 一般權限框是黃的；有危險代碼、沒讀完整是紅的', () => {
  assert.equal(askTone(permReq()), 'normal')
  assert.equal(askTone(permReq({ risk: { codes: ['delete_recursive'] } })), 'danger')
  assert.equal(askTone(permReq({ risk: { codes: [], uncertain: true } })), 'danger')
  assert.equal(askTone(permReq({ complete: false })), 'danger')
})

test('#3087 整框每項都要按住的畫面（信任資料夾、額度選單）是紅的；提問框是黃的', () => {
  assert.equal(askTone(req({ options_full: TRUST, risk: { codes: [] } })), 'danger')
  assert.equal(askTone(req({ options_full: USAGE, risk: { codes: [] } })), 'danger')
  assert.equal(askTone(req({ options: [opt(1, '紅'), opt(2, '綠')] })), 'normal')
})

test('#3087 框的顏色：有請求照請求，只看得到名單上的畫面字就照畫面種類', () => {
  const ask = cur => ({ cur, result: null, waiting: false })
  assert.equal(boxView({ friend: friend({ psm: label('trust') }), ask: ask(permReq()) }).tone, 'normal', '請求說了算')
  assert.equal(boxView({ friend: friend({ psm: label('bypass_warning') }), ask: ask(req({})) }).tone, 'danger', '沒帶任何選項的請求看不出種類，照畫面')
  for (const code of DANGER_SCREENS) assert.equal(boxView({ friend: friend({ psm: label(code) }) }).tone, 'danger', code)
  for (const code of ['permission', 'question', 'attention']) assert.equal(boxView({ friend: friend({ psm: label(code) }) }).tone, 'normal', code)
})

test('#3087 第一次開啟的確認（信任資料夾、略過權限，名單上沒有畫面字）：手和框都是紅的', () => {
  const agent = { name: 'claude · 小乙 #123', kind: 'process', receivable: false, detail: AWAITING_DETAIL, online: true }
  const waiting = buildFriends([{ id: 'Q', name: '辦公室', agents: [agent] }]).find(f => f.awaiting)
  assert.equal(waiting.psm, '')
  assert.equal(waitTone(waiting, []), 'danger')
  assert.equal(boxView({ friend: waiting }).tone, 'danger')
})

test('#3090 名單大手：沒在等、離線、群組、剛按過都不出', () => {
  const stuck = friend({ psm: label('permission') })
  assert.equal(waitTone(friend(), []), '')
  assert.equal(waitTone(friend({ psm: label('permission'), status: 'offline' }), []), '')
  assert.equal(waitTone(friend({ psm: label('permission'), room: true }), [permReq()]), '')
  assert.equal(waitTone(stuck, [], 'f1'), '')
  assert.equal(waitTone(null, [permReq()]), '')
  assert.equal(waitTone(stuck, []), 'normal')
  assert.equal(waitTone(friend({ psm: `背景工作 1 件・${label('trust')}` }), []), 'danger')
  assert.equal(waitTone(friend({ psm: label('login') }), []), 'normal', '停在登入也舉手')
  assert.equal(waitTone(friend({ psm: label('login'), status: 'offline' }), []), '', '離線的登入不出')
  assert.equal(waitTone(friend({ psm: label('login') }), [], 'f1'), '', '剛按過的登入先收掉')
  assert.equal(waitTone(friend({ psm: label('usage_limit') }), []), '', '額度用完照舊不出')
})

test('#3090 名單大手：手上有那一筆請求就照請求分紅黃（剛按過別筆也一樣出）', () => {
  assert.equal(waitTone(friend(), [permReq()]), 'normal', '名單的畫面字還沒到，有請求就出')
  assert.equal(waitTone(friend(), [permReq({ risk: { codes: ['disk_system'] } })]), 'danger')
  assert.equal(waitTone(friend(), [permReq()], 'f1'), 'normal', '又來一筆新的請求')
  assert.equal(waitTone(friend({ node: 'R' }), [permReq()]), '', '別台的同一位不算')
})

// 權限框：permission_text 保留游標；說明與頁尾照畫面
const PERM_TEXT = " Bash command\n   npm run build\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again\n   3. No\n\n Esc to cancel · Tab to amend"
// 提問框：phone_text 拿掉游標與自由輸入那一行，說明縮排更深
const QUESTION_TEXT = '☐ 顏色\n\n你喜歡哪種顏色？\n\n  1. 紅\n     紅色\n  2. 綠\n     綠色\n  3. 藍\n     藍色'
const COLORS = [opt(1, '紅'), opt(2, '綠'), opt(3, '藍')]

test('#3088 權限框：選項列拿掉，本文與結尾提示列留著', () => {
  assert.deepEqual(splitOptions(PERM_TEXT, PERMISSION), { text: ' Bash command\n   npm run build\n\n Do you want to proceed?\n\n Esc to cancel · Tab to amend', notes: {} })
})

test('#3088 提問框：說明小字跟著它自己的按鈕', () => {
  assert.deepEqual(splitOptions(QUESTION_TEXT, COLORS), { text: '☐ 顏色\n\n你喜歡哪種顏色？', notes: { 1: '紅色', 2: '綠色', 3: '藍色' } })
})

test('#3088 折行的長選項：電腦端接成一句當按鈕字，這裡對得上，不能當成說明', () => {
  const text = " Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again for npm run build\n      commands in this folder\n   3. No"
  const options = [opt(1, 'Yes'), opt(2, "Yes, and don't ask again for npm run build commands in this folder"), opt(3, 'No')]
  assert.deepEqual(splitOptions(text, options), { text: ' Do you want to proceed?', notes: {} })
})

// 超過 200 字的授權範圍：電腦端截掉補「…」，後台與畫面端另外硬切 200 字；切掉的後半段只剩摘錄裡有
const SCOPE = `Yes, and don't ask again for ${'git push --force-with-lease origin work/'.repeat(6)}commands in this folder`
const FOLDED = SCOPE.match(/.{1,70}(?:\s|$)/g).map(s => s.trimEnd())
const SCOPE_TEXT = ` Do you want to proceed?\n ❯ 1. Yes\n   2. ${FOLDED.join('\n      ')}\n   3. No`
const scopeOptions = second => [opt(1, 'Yes'), opt(2, second), opt(3, 'No')]
const CUT = `${SCOPE.slice(0, 199)}…`

test('#3088 截短過的按鈕字不拆：切掉的後半段只剩摘錄裡有', () => {
  for (const sent of [CUT, SCOPE]) {   // 第二個原樣進來，由 normalizeList 硬切
    const { options } = req({ options: scopeOptions(sent) })
    assert.equal(options[1].label.length, 200)
    assert.equal(splitOptions(SCOPE_TEXT, options), null, '畫面上折行')
    assert.equal(splitOptions(` 1. Yes\n 2. ${SCOPE}\n 3. No`, options), null, '畫面上沒折行')
  }
})

test('#3088 本文裡另一組編號清單要留著', () => {
  const text = '☐ 色\n\n1. 第一點\n2. 第二點\n\n  1. Yes\n  2. No'
  assert.equal(splitOptions(text, [opt(1, 'Yes'), opt(2, 'No')])?.text, '☐ 色\n\n1. 第一點\n2. 第二點')
})

test('#3088 有一項對不上、多一顆或少一顆按鈕：整段照原樣（回 null）', () => {
  assert.equal(splitOptions(QUESTION_TEXT, [opt(1, '紅'), opt(2, '黃'), opt(3, '藍')]), null, '字對不上')
  assert.equal(splitOptions(QUESTION_TEXT, COLORS.slice(0, 2)), null, '畫面多一項沒有按鈕')
  assert.equal(splitOptions('q\n  1. 紅\n  2. 綠', COLORS), null, '按鈕多一顆')
  assert.equal(splitOptions(PERM_TEXT, [opt(1, '只有這一次'), opt(3, '拒絕')]), null, '舊電腦的中文按鈕')
  assert.equal(splitOptions('沒有任何編號', COLORS), null)
  assert.equal(splitOptions('', []), null)
})

test('按鈕序號就是電腦端給的序號：中間缺號也不重編，送出去的是同一個', () => {
  for (const over of [{ options: [opt(1, 'Yes'), opt(3, 'No')] }, { options_full: [opt(1, 'Yes', 'allow_once'), opt(3, 'No', 'deny')], risk: { codes: [] } }]) {
    const cur = req(over)
    assert.deepEqual(optionsView(cur).map(o => o.n), [1, 3])
    assert.equal(decideArgs(cur, optionsView(cur)[1].n).choiceN, 3)
  }
})

const body = async o => {
  const { AsnAskBody } = await import('../../ui/parts/ask-box.mjs')
  const cur = req({ prompt_text: QUESTION_TEXT, options: COLORS, ...o })
  const view = { opts: cur.options.map(x => ({ ...x, hold: false })), risk: null, trunc: '', held: false }
  const acts = { press() {}, holdStart() {}, holdEnd() {}, holdKey() {}, holdKeyUp() {} }
  return state => mountComponent(AsnAskBody, { ask: { cur, result: null, waiting: false, armed: true, busy: false, error: '', ...state }, view, acts, holding: 0 })
}

test('#3088 畫面：按鈕在、內容讀完整時選項只在按鈕上，說明在按鈕裡', async () => {
  const m = (await body())({})
  try {
    assert.equal(m.find('.m-perm-text').textContent.includes('1. 紅'), false)
    assert.deepEqual(m.findAll('.m-term-opt .m-opt-desc').map(n => n.textContent), ['紅色', '綠色', '藍色'])
  } finally { m.unmount() }
})

test('#3088 畫面：內容沒讀完整、或按鈕收掉了（已送出）時，全文照原樣', async () => {
  for (const [o, state] of [[{ complete: false }, {}], [{}, { waiting: true }]]) {
    const m = (await body(o))(state)
    try { assert.equal(m.find('.m-perm-text').textContent.includes('1. 紅'), true, JSON.stringify([o, state])) } finally { m.unmount() }
  }
})

test('#3088 畫面：授權範圍被截短時，框裡還讀得到結尾', async () => {
  const m = (await body({ prompt_text: SCOPE_TEXT, options: scopeOptions(CUT) }))({})
  try { assert.equal(m.find('.m-perm-text').textContent.includes(FOLDED.at(-1)), true) } finally { m.unmount() }
})

test('#3087 畫面：紅色的框帶 is-danger', async () => {
  const { AsnAskBox } = await import('../../ui/parts/ask-box.mjs')
  for (const [code, red] of [['trust', true], ['permission', false]]) {
    const m = mountComponent(AsnAskBox, { box: boxView({ friend: friend({ psm: label(code) }) }), body: null })
    try { assert.equal(m.find('.asn-askbox').classList.contains('is-danger'), red, code) } finally { m.unmount() }
  }
})

test('#3090 畫面：大手只在有顏色時出現，紅的帶 is-danger', async () => {
  const { AsnWaitHand } = await import('../../ui/parts/ask-box.mjs')
  for (const [tone, shown, red] of [['', false, false], ['normal', true, false], ['danger', true, true]]) {
    const m = mountComponent(AsnWaitHand, { tone })
    try {
      const hand = m.find('.asn-waithand')
      assert.equal(!!hand, shown, tone)
      assert.equal(!!hand?.classList.contains('is-danger'), red, tone)
    } finally { m.unmount() }
  }
})

test('#3090 手機與電腦的名單每一列都放了大手（夥伴分頁與對話分頁）', () => {
  for (const page of ['list/list']) {
    const html = read(`../../ui/pages/${page}.html`)
    assert.equal(html.includes(':tone="handOf(c)"'), true, `${page} 夥伴列`)
    assert.equal(html.includes(':tone="handOf(x.friend)"'), true, `${page} 對話列`)
    assert.match(read('../../ui/parts/roster-row.mjs'), /<asn-wait-hand :tone="tone">/, '名單列元件裡放大手')
    assert.match(read(`../../ui/pages/${page}.js`), /app\.component\('asn-wait-hand', AsnWaitHand\)/, page)
  }
})
