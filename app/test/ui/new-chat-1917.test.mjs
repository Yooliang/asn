import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { buildOpRequest, menuItems, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opStep } from '../../ui/lib/mobile/mobile-ops.mjs'
import { partnerOpBody } from '../../ui/lib/web/web-remote-ops.mjs'

const F = (engine, status = 'idle') => ({ id: `H/${engine}`, partnerId: 'p_00000000000000001917', node: 'H', agent: engine, nick: engine, device: '家用機', status, engine })
const ctx = { machines: { H: { online: true, launcher: { profiles: [] } } }, loaded: true, signedIn: true, checking: false, authError: '', loadError: '' }
const SURFACES = ['context', 'panel', 'more', 'phone']
const row = (f, key, surface) => buildPartnerMenu(f, ctx, surface).find(i => String(i.key).replace(/^p:/, '') === key)
const words = t => `${t.lead}${t.points.join('')}`

test('#1917 背景的 Gemini、Grok 和 pi 有「換班接手」也有「開新對話」，四個選單入口都一樣；別種夥伴不列開新對話', () => {
  for (const s of SURFACES) {
    for (const engine of ['gemini', 'grok', 'pi']) {
      assert.match(row(F(engine), 'handover', s).label, /^換班接手/, `${engine} ${s}`)
      const fresh = row(F(engine), 'new_chat', s)
      assert.match(fresh.label, /^開新對話/)
      assert.equal(fresh.ok, true)
    }
    assert.equal(row(F('claude'), 'new_chat', s), undefined, s)
  }
  assert.equal(menuItems(F('claude'), ctx).find(i => i.key === 'new_chat').reason, '這種夥伴還不能從這裡開新對話')
})

test('#1917 確認框講得出差別：換班先寫交接、寫不出就不換；開新對話不寫交接、不記得', () => {
  assert.equal(opStep('new_chat'), 'confirm')
  const hand = opDialogText('handover', 'Gemini', '家用機', 'acp')
  assert.equal(hand.title, '換班接手')
  assert.match(words(hand), /寫成交接.*停下這一輪.*寫不出交接就不換/)
  assert.match(words(hand), /還沒更新的話，會直接開新對話、不寫交接/)
  assert.doesNotMatch(words(opDialogText('handover', 'Gemini', '家用機', 'acp', { elsewhere: false })), /還沒更新/)
  const fresh = opDialogText('new_chat', 'Gemini', '家用機', 'acp')
  assert.deepEqual([fresh.title, fresh.ok, fresh.auto], ['開新對話', '開新對話', false])
  assert.match(words(fresh), /不寫交接，它不會記得.*往來記錄/)
  assert.match(words(opDialogText('new_chat', '小丙', '家用機', 'pi')), /會關掉現在的視窗，用同一個名字再開一個/)
})

test('#1917 做完的那一句照實說：有寫交接、舊版電腦端直接開新的、開新對話、舊版不認得', () => {
  const say = (op, r) => opProgressView(r, { op }).text
  assert.equal(say('handover', { status: 'ok', result: { kind: 'acp', handoff_done: true, handoff_path: 'x.md' } }), '已換班，新的對話會帶著交接，下一封信來就接著做')
  assert.equal(say('handover', { status: 'ok', result: { kind: 'acp', handoff_done: false } }), '已開新對話。那台電腦的 ASN 還不會請它寫交接，更新後才會')
  assert.equal(say('new_chat', { status: 'ok', result: { kind: 'acp' } }), '已開新對話，它不記得之前聊過的內容')
  assert.equal(say('new_chat', { status: 'failed', detail: '這個版本的 ASN 不認得「new_chat」這個動作' }), '沒有成功：那台電腦的 ASN 還不能這樣開新對話，請先更新')
})

test('#1917 寫不出交接的那一句帶著下一步，選單上真的有那一項', () => {
  const detail = '它原本的對話接不回來了，寫不出交接。換班沒做成，它照舊。可以再試一次，或從選單按「開新對話」：不要交接，直接換一段新的'
  const v = opProgressView({ status: 'failed', detail, result: { kind: 'acp', next: 'new_chat' } }, { op: 'handover' })
  assert.match(v.text, /從選單按「開新對話」/)
  assert.equal(row(F('gemini'), 'new_chat', 'more').label.replace('…', ''), '開新對話')
})

test('#1917 送出的內容只有是哪一位和動作', () => {
  const want = { node: 'H', op: 'new_chat', partner_id: 'p_00000000000000001917' }
  assert.deepEqual(buildOpRequest(F('gemini'), 'new_chat', { note: 'x' }), want)
  assert.deepEqual(partnerOpBody({ body: { ...want, note: 'x' } }), want)
})

test('#1917 網頁版換班：先寫交接的記號照樣送出去，別的操作不帶', () => {
  const body = { node: 'H', partner_id: 'p_00000000000000001917', op: 'handover', with_handoff: true }
  assert.deepEqual(partnerOpBody({ body }), body)
  const { with_handoff: _, ...plain } = body
  assert.deepEqual(partnerOpBody({ body: plain }), plain)
  assert.deepEqual(partnerOpBody({ body: { ...body, op: 'new_chat' } }), { ...plain, op: 'new_chat' })
})
