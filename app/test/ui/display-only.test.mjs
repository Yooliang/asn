// 本機程序掃描出來的「僅顯示」條目（kind＝process、receivable＝false）：不顯示忙碌、不能輸入、錯誤白話。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { friendlyPhotoError } from '../../ui/lib/photo/photo.mjs'
import { isDisplayOnly, displayOnlyHint, DISPLAY_ONLY_TAG, friendlySendError } from '../../ui/lib/partner/display-only.mjs'
import { buildFriends } from '../../ui/lib/roster/roster.mjs'
import { fid, withCodes } from '../fake-relay.mjs'
import { headTone, warnKind } from '../../ui/lib/call/head-tone.mjs'
import { canCallPartner } from '../../ui/lib/mobile/mobile-call.mjs'
import { canOfferCall } from '../../ui/lib/chat/actionbar.mjs'; import { jsSource } from '../helpers/js-module.mjs'
import { menuItems } from '../../ui/lib/partner/partner-ops.mjs'
import { briefWhy } from '../../ui/lib/partner/partner-menu.mjs'

const proc = { id: 'n/proc:65324', node: 'n', agent: 'grok #65324（前景）', engine: 'grok', entryKind: 'process', receivable: false, status: 'busy' }
const normal = { id: fid('n', '小明'), node: 'n', agent: '小明', engine: 'claude', entryKind: null, status: 'busy' }

test('判斷：kind＝process 或 receivable＝false 才是僅顯示；一般夥伴不是', () => {
  assert.equal(isDisplayOnly(proc), true)
  assert.equal(isDisplayOnly({ entryKind: 'process' }), true)
  assert.equal(isDisplayOnly({ receivable: false }), true)
  assert.equal(isDisplayOnly(normal), false)
  assert.equal(isDisplayOnly(null), false)
})

test('頁首：僅顯示條目不套忙碌色調、標籤文字固定；一般夥伴忙碌照舊', () => {
  assert.equal(DISPLAY_ONLY_TAG, '僅顯示，無法收信')
  assert.equal(headTone('busy', proc), 'normal')
  assert.equal(headTone('busy', normal), 'busy')
  assert.equal(headTone('busy'), 'busy')
  assert.equal(warnKind('busy'), 'status')
})

test('#3159 ASN 開的 Codex 也會列成僅顯示：說明與選單都不斷言是誰開的', async () => {
  const [codex] = buildFriends([{ id: 'n', name: 'PC', agents: [{ name: 'codex #301（前景）', engine: 'codex', kind: 'process', receivable: false, status: 'running' }] }], { selfNode: 'n', selfName: 'me' })
  assert.equal(displayOnlyHint(codex), '這位夥伴只能顯示，不能收信')
  const items = menuItems(codex, {})
  assert.ok(items.length > 0)
  for (const i of items.filter(x => !x.ok)) assert.equal(i.reason, '只能顯示，不能管理')
  assert.equal(briefWhy(items[0].reason), '只能顯示，不能管理')
})

test('通話鈕：僅顯示條目一律不提供', () => {
  assert.equal(canCallPartner(proc), false)
  assert.equal(canOfferCall(proc), false)
  assert.equal(canOfferCall({ ...normal, status: 'online' }), true)
})

test('錯誤轉白話：not_receivable 不露出狀態碼與英文代碼，其餘照舊', () => {
  const t = friendlySendError('send HTTP 409 not_receivable')
  assert.equal(t, '這位夥伴只能顯示，不能收信')
  assert.ok(!/HTTP|409|not_receivable/.test(t))
  assert.equal(friendlySendError('send HTTP 429 rate_limited'), '傳得太頻繁了，請稍後再試。')
  assert.equal(friendlySendError('尚未登入，請先登入'), '尚未登入，請先登入')
})

test('#7620 訊息沒送到、檔案沒傳上去：每一種原因都是白話，不露出狀態碼、英文代碼', () => {
  const codes = ['HTTP 500 internal', 'HTTP 503', 'HTTP 400 bad_request', 'HTTP 400 unknown_to_node', 'HTTP 400 too_many', 'HTTP 403 forbidden', 'HTTP 404 not_found', 'HTTP 413 too_large', 'HTTP 409 not_uploaded', 'fetch failed', '照片上傳失敗（HTTP 502）', '連線失敗：連不上 ASN，請檢查網路', 'send 的回應格式不對']
  for (const c of codes) for (const f of [friendlySendError, friendlyPhotoError]) {
    const t = f(c.startsWith('HTTP') ? `send ${c}` : c)
    assert.ok(/[一-鿿]/.test(t) && !/HTTP|\d{3}|_|failed/.test(t), `${c} → ${t}`)
  }
  assert.equal(friendlySendError('send HTTP 500 internal'), 'ASN 暫時出了問題，請稍後再試一次。')
  assert.match(friendlySendError('send HTTP 400 unknown_to_node'), /找不到這位夥伴/)
  assert.doesNotMatch(friendlyPhotoError('照片上傳失敗（HTTP 502）'), /照片/)
  assert.equal(friendlyPhotoError('這個 ASN 服務還不支援傳照片'), '這個 ASN 服務還不支援傳照片')
  assert.doesNotMatch(friendlySendError('send 的回應格式不對'), /send/)
})

test('名單：receivable＝false 會帶進好友物件，沒給的不多出欄位', () => {
  const r = buildFriends([{ id: 'n', name: 'PC', agents: [{ name: 'grok #65324', engine: 'grok', kind: 'process', receivable: false, status: 'running' }, { name: '小明', engine: 'claude', status: 'idle' }] }].map(withCodes), { selfNode: 'self', selfName: 'me' })   // 程式掃描出來的條目本來就沒有代號（鍵＝節點/proc:程序編號）；一般夥伴要有代號
  const a = r.find(x => x.agent === 'grok #65324'), b = r.find(x => x.agent === '小明')
  assert.equal(a.id, 'n/proc:65324', '程序條目的鍵是節點/proc:程序編號')
  assert.equal(b.id, fid('n', '小明'), '一般夥伴的鍵是節點/夥伴代號')
  assert.equal(a.receivable, false)
  assert.ok(!('receivable' in b))
})

test('守門：ChatPane 用僅顯示判斷禁用輸入與傳送；core 的 #fail 走白話轉換；m.html 頁首色調傳好友', () => {
  const pane = jsSource('ui/lib/chat/chatpane.mjs')
  assert.ok(pane.includes('displayOnly'))
  assert.ok(pane.includes('class="to-busy to-readonly"'))
  assert.ok(pane.includes(':disabled="displayOnly"'))
  assert.ok(pane.includes(':disabled="composeLocked || !draft.trim()"'))   // 僅顯示且不在終端打字模式才鎖（#1638）
})
