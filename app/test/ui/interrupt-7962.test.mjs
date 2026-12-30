import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPartnerMenu } from '../../ui/lib/partner/partner-menu.mjs'
import { menuItems, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { opDialogText } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { opStep, opWantsRecord } from '../../ui/lib/mobile/mobile-ops.mjs'
import { partnerOpBody } from '../../ui/lib/web/web-remote-ops.mjs'

const F = (engine, status, o = {}) => ({ id: `H/${engine}`, partnerId: 'p_00000000000000007962', node: 'H', agent: engine, nick: engine, device: '家用機', status, engine, ...o })
const ctx = { machines: { H: { online: true, launcher: { profiles: [] } } }, loaded: true, signedIn: true, checking: false, authError: '', loadError: '' }
const SURFACES = ['context', 'panel', 'more', 'phone']
const stop = (f, surface, c = ctx) => buildPartnerMenu(f, c, surface).find(i => String(i.key).replace(/^p:/, '') === 'interrupt')
const item = (f, c = ctx) => menuItems(f, c).find(i => i.key === 'interrupt')

test('#7962 背景的 Gemini、Grok 和 pi 視窗正在做事時，電腦、手機、網頁四個選單入口都有「停下這一輪」而且按得下去', () => {
  for (const engine of ['gemini', 'grok', 'pi']) {
    for (const status of ['busy', 'away', 'unknown']) {
      for (const s of SURFACES) {
        const row = stop(F(engine, status), s)
        assert.equal(row?.ok, true, `${engine} ${status} ${s}`)
        assert.match(row.label, /^停下這一輪/)
      }
    }
  }
})

test('#7962 沒在做事時選單不列；資料裡的說明是「不用停」', () => {
  for (const status of ['online', 'idle', 'offline', 'stopped', 'quota', 'login-required', undefined]) {
    for (const s of SURFACES) for (const engine of ['gemini', 'pi']) assert.equal(stop(F(engine, status), s), undefined, `${engine} ${status} ${s}`)
    for (const engine of ['gemini', 'pi']) assert.equal(item(F(engine, status)).ok, false)
  }
  for (const engine of ['gemini', 'pi']) assert.equal(item(F(engine, 'idle')).reason, '它現在沒有在做事，不用停')
})

test('#7962 還停不了的（Claude）忙碌時變灰並說怎麼辦，說明 20 字內不截斷', () => {
  for (const [engine, why] of [['claude', '請在它的終端畫面按 Esc 停下']]) {
    for (const s of SURFACES) {
      const row = stop(F(engine, 'busy'), s)
      assert.deepEqual([row.ok, row.reason], [false, why], `${engine} ${s}`)
      assert.ok(row.reason.length <= 20)
    }
  }
})

test('#7962 登入、電腦在線、開放遠端管理的條件照舊管得到', () => {
  const f = F('gemini', 'busy')
  assert.equal(item(f, { ...ctx, signedIn: false }).ok, false)
  assert.equal(item(f, { ...ctx, machines: { H: { online: false } } }).ok, false)
  assert.equal(item(f, { ...ctx, machines: { H: { online: true, launcher: null } } }).ok, false)
})

test('#7962 先問再停；確認框說清楚對話留著、排著的信會接著做', () => {
  assert.equal(opStep('interrupt'), 'confirm')
  const t = opDialogText('interrupt', 'Gemini', '家用機', 'acp')
  assert.equal(t.auto, false)
  assert.match(`${t.lead}${t.points.join('')}`, /Gemini.*對話留著.*接著做/)
})

test('#7962 網頁送出的內容收得下', () => {
  assert.deepEqual(partnerOpBody({ body: { node: 'H', partner_id: 'p_00000000000000007962', op: 'interrupt', note: 'x' } }), { node: 'H', op: 'interrupt', partner_id: 'p_00000000000000007962' })
})

test('#7962 結果分三種：停下了、本來就沒在做、停不下來加原因；舊版電腦回的英文代號不上畫面', () => {
  const view = row => opProgressView(row, { op: 'interrupt' }).text
  assert.equal(view({ status: 'ok', result: { kind: 'acp', halted: true } }), '已停下這一輪，對話還在')
  const waits = '停下來了，對話還在；之後的信要等有人在它的視窗送出一句話，才會接著處理'
  assert.equal(view({ status: 'ok', detail: waits, result: null }), waits, 'Codex 視窗裡有草稿時，電腦端那一句原樣顯示')
  assert.equal(opWantsRecord('interrupt', 'done'), true, '那一句要留在對話裡，不能幾秒就不見')
  const idle = opProgressView({ status: 'failed', detail: '它現在沒有在做事，不用停' }, { op: 'interrupt' })
  assert.deepEqual([idle.text, idle.noRetry], ['沒有成功：它現在沒有在做事，不用停', true])
  assert.equal(view({ status: 'failed', detail: '還沒停下來，稍後再看一次名單' }), '沒有成功：還沒停下來，稍後再看一次名單')
  const old = view({ status: 'failed', detail: '這個版本的 ASN 不認得「interrupt」這個動作' })
  assert.equal(old, '沒有成功：那台電腦的 ASN 還不能停下這一輪，請先更新')
})
