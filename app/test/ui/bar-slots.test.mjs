// #539 對話上方固定 6 格：barSlots 的順序、反灰與原因（20 字內）。右鍵選單也用同一個函式（list.js）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { BAR_KEYS, NO_TERM_WHY, TASKS_WHY, barSlots, modelViaPartnerOp } from '../../ui/lib/chat/actionbar.mjs'
import { WHY_MAX, briefWhy } from '../../ui/lib/partner/partner-menu.mjs'
import { REASON } from '../../ui/lib/partner/partner-ops.mjs'
import { canOfferSubagents } from '../../ui/lib/tasks/subagents.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
const F = (o = {}) => ({ id: 'H/a', partnerId: 'p_00000000000000000004', node: 'H', agent: 'a', nick: 'a', status: 'idle', engine: 'claude', ...o })
const ops = { loaded: true, signedIn: true, machines: { H: { online: true, launcher: { profiles: [] } } } }
const CTX = { selfNode: 'H', api: true, callable: true, subagents: true, tasks: true, ops, manageCount: 5 }
const view = (f, ctx = CTX) => Object.fromEntries(barSlots(f, ctx).map(s => [s.key, s]))
const oks = (f, ctx = CTX) => barSlots(f, ctx).map(s => s.ok)

test('固定 6 格、順序不變；任何夥伴都 6 格；反灰一定有原因、能用一定沒有；原因 20 字內', () => {
  const kinds = [F(), F({ status: 'offline' }), F({ engine: 'gemini' }), F({ engine: 'grok' }), F({ engine: 'pi' }), F({ receivable: false }), F({ entryKind: 'process', engine: 'pi' }), F({ pending: true }), F({ node: 'W' }), F({ engine: 'codex' }), null]
  for (const f of kinds) {
    for (const ctx of [CTX, {}, { ...CTX, ops: { signedIn: false } }]) {
      const s = barSlots(f, ctx)
      assert.deepEqual(s.map(x => x.key), BAR_KEYS, JSON.stringify(f))
      for (const x of s) {
        assert.equal(Boolean(x.reason), !x.ok, `${x.key} ${JSON.stringify(f)}`)
        assert.ok(x.reason.length <= WHY_MAX, `${x.key}：${x.reason}`)
        assert.ok(!/[A-Za-z]{4,}/.test(x.reason.replace(/Claude/g, '')), `純中文（產品名除外）：${x.reason}`)
      }
    }
  }
  assert.deepEqual(BAR_KEYS, ['call', 'window', 'model', 'subs', 'tasks', 'manage'])
})

test('閒置的本機 Claude：沒有背景工作時工作項目反灰；第 2 格看得到終端是可按的「終端」，看不到是反灰的「終端」', () => {
  const ready = { ...CTX, term: true }
  assert.deepEqual(oks(F(), ready), [true, true, true, true, false, true])
  assert.deepEqual([view(F()).tasks.reason, view(F()).tasks.count], [TASKS_WHY.none, 0])
  assert.deepEqual([view(F(), ready).window.label, view(F(), ready).window.term], ['終端', true])
  assert.deepEqual([view(F()).window.label, view(F()).window.ok, view(F()).window.reason], ['終端', false, NO_TERM_WHY])
  assert.equal(view(F(), { ...CTX, manageCount: 0 }).manage.ok, false, '管理選單沒有項目就反灰')
  assert.equal(view(F(), { ...CTX, callable: false }).call.reason, '這個畫面沒有語音功能')
})

test('離線的 Claude：第 2 格變「喚醒」可按；通話、切換模型、子代理反灰並說要先喚醒；管理可按', () => {
  const v = view(F({ status: 'offline' }))
  assert.deepEqual(oks(F({ status: 'offline' })), [false, true, false, false, false, true])
  assert.equal(v.call.reason, '夥伴離線，不能通話')
  assert.deepEqual([v.window.label, v.window.wake], ['喚醒', true])
  for (const k of ['model', 'subs']) assert.equal(v[k].reason, '夥伴離線，要先喚醒', k)
})

test('ACP 工作者（名單上 engine 是 gemini／grok）：第 2 格「ACP 模式」反灰；切換模型可按（照右鍵 menuItems）；子代理不適用', () => {
  for (const engine of ['gemini', 'grok', 'agy']) {
    const f = F({ engine })
    const v = view(f)
    assert.deepEqual([v.window.label, v.window.ok, v.window.reason], ['ACP 模式', false, '內建通道執行，沒有視窗'], engine)
    assert.equal(v.model.ok, true, `${engine}：對話頁和右鍵一樣可以換模型`)
    assert.equal(v.subs.ok, false)
    assert.equal(modelViaPartnerOp(f), true, '走夥伴管理對話框（手動輸入代號）')
  }
  assert.equal(view(F({ engine: 'gemini', status: 'offline' })).model.reason, '工作者已離線')
  assert.equal(view(F({ engine: 'gemini' }), { ...CTX, ops: { signedIn: false } }).model.ok, false, '沒登入就跟右鍵一樣反灰')
  assert.equal(view(F({ engine: 'grok', kind: 'grok', node: 'G' })).window.label, '終端', '雲端代理不是 ACP')
})

test('pi 視窗：切換模型可按（向 pi 查清單）、子代理看得到；別台電腦的 pi 照右鍵規則', () => {
  const v = view(F({ engine: 'pi' }))
  assert.equal(v.model.ok, true)
  assert.equal(modelViaPartnerOp(F({ engine: 'pi' })), true)
  assert.equal(v.subs.ok, true)
  assert.equal(view(F({ engine: 'muse' })).subs.reason, '看不到這一家的子代理')
  assert.equal(v.window.label, '終端', 'pi 照一般夥伴放「終端」')
  assert.equal(modelViaPartnerOp(F()), false, 'Claude 用型號選單')
})

test('唯讀（自己開的程式、不能收信）與等待中（視窗開啟中）', () => {
  const ro = view(F({ receivable: false }))
  assert.deepEqual([ro.call.ok, ro.call.reason], [false, '只能顯示，不能通話'])
  assert.deepEqual([ro.model.ok, ro.subs.ok], [false, false])
  const proc = view(F({ entryKind: 'process', engine: 'pi', agent: 'pi #3（前景）' }))
  assert.equal(proc.model.reason, '只能顯示，不能管理')
  const p = view(F({ pending: true }))
  assert.deepEqual(oks(F({ pending: true })), [false, false, false, false, false, true])
  for (const k of ['call', 'window', 'model', 'subs']) assert.equal(p[k].reason, '視窗還在開啟中', k)
})

test('別台電腦、沒有 transport、沒選到夥伴', () => {
  const w = view(F({ node: 'W' }))
  for (const k of ['window', 'subs']) assert.equal(w[k].reason, '視窗在另一台電腦上', k)
  assert.equal(w.model.reason, '這台電腦沒開放遠端管理', '跟手機一樣看那台開不開放（#8048）')
  const open = { ...CTX, ops: { ...ops, machines: { ...ops.machines, W: { online: true, launcher: { profiles: [] } } } } }
  assert.equal(view(F({ node: 'W' }), open).model.ok, true)
  assert.equal(view(F({ node: 'W', receivable: false }), open).model.reason, '只能顯示，不能切換')
  assert.equal(view(F({ node: 'W', engine: 'codex' }), open).model.ok, false)
  assert.deepEqual([modelViaPartnerOp(F({ node: 'W' }), 'H'), modelViaPartnerOp(F(), 'H'), modelViaPartnerOp(null, 'H')], [true, false, false])
  const noApi = view(F(), { ...CTX, api: false })
  assert.equal(noApi.window.reason, NO_TERM_WHY)
  assert.equal(noApi.model.reason, '這個畫面不能切換模型')
  assert.ok(barSlots(null).every(s => !s.ok && s.reason === '沒有選到夥伴'))
})

test('子代理那一格與 canOfferSubagents 一致；切換模型帶查詢結果時照查詢', () => {
  for (const f of [F(), F({ node: 'W' }), F({ engine: 'gemini' }), F({ engine: 'codex' }), F({ pending: true })]) {
    assert.equal(view(f).subs.ok, canOfferSubagents(f, { selfNode: 'H', engine: f.engine }), JSON.stringify(f))
  }
  assert.equal(view(F(), { ...CTX, modelQuery: { state: 'checking', items: [] } }).model.reason, '檢查中…')
  assert.equal(view(F(), { ...CTX, modelQuery: { state: 'ready', items: [{ id: 'x' }] } }).model.ok, true)
  assert.equal(view(F(), { ...CTX, modelQuery: { state: 'ready', items: [] } }).model.reason, '查不到可切換的模型')
})

test('長原因縮成 20 字內：認得的換短說法，其餘截斷', () => {
  assert.equal(briefWhy(REASON.closed), '這台電腦沒開放遠端管理')
  assert.equal(briefWhy('短的'), '短的')
  const cut = briefWhy('一'.repeat(30))
  assert.equal(cut.length, WHY_MAX)
  assert.ok(cut.endsWith('…'))
  for (const r of Object.values(REASON)) assert.ok(briefWhy(r).length <= WHY_MAX, r)
})

test('接線：名單右鍵用 barSlots 的第 3 格與 partnerMenuItems；ACP／pi 的切換模型開夥伴管理對話框', () => {
  const js = jsSource('ui/pages/list/list.js'), html = read('ui/pages/list/list.html'), bar = read('ui/lib/chat/actionbar.mjs')
  assert.match(js, /const s = barSlots\(c, \{ selfNode: info\.node, api: true, ops: buddyOpsCtx\.value, modelQuery: buddyModel\.show \? buddyModel : null \}\)/)
  assert.doesNotMatch(js, /it\.key === 'adopt'/, '#1557：右鍵沒有納入管理（搬到工作管理員）')
  assert.doesNotMatch(bar + js + read('ui/lib/launch/model-switch.mjs') + read('ui/lib/tasks/subagents.mjs'), /friend\.engine === 'acp'|c\.engine === 'acp'/, 'ACP 一律看 partnerEngine')
})

test('工作項目（#539 之三）：件數從個人訊息讀；本機有件數可按；0 件、離線、開啟中、別台電腦、不能查的畫面反灰', () => {
  const busy = F({ psm: 'demo・背景工作 3 件' })
  assert.deepEqual(view(busy).tasks, { key: 'tasks', label: '工作項目', ok: true, reason: '', count: 3, idle: 0 })
  const remote = view(F({ node: 'W', psm: 'demo・背景工作 2 件' })).tasks
  assert.deepEqual([remote.ok, remote.reason, remote.count], [false, TASKS_WHY.remote, 2], '別台電腦照樣顯示件數，列表只有本機看得到')
  assert.deepEqual([view(F({ psm: 'demo' })).tasks.ok, view(F({ psm: 'demo' })).tasks.reason], [false, TASKS_WHY.none])
  const off = view(F({ status: 'offline', psm: 'demo・背景工作 3 件' })).tasks
  assert.deepEqual([off.ok, off.count, off.reason], [false, 0, '夥伴離線，要先喚醒'], '離線時舊的件數不算')
  assert.deepEqual([view(F({ pending: true, psm: '背景工作 1 件' })).tasks.reason], ['視窗還在開啟中'])
  assert.equal(view(busy, { ...CTX, tasks: false }).tasks.reason, TASKS_WHY.noApi)
  for (const r of Object.values(TASKS_WHY)) assert.ok(r.length <= WHY_MAX, r)
  assert.equal(barSlots(null).find(s => s.key === 'tasks').count, 0)
})

test('工作項目（#1368）：件數只算在跑的；有閒置不反灰、數字 0 照樣點得開；在跑與閒置都 0 才反灰；別台電腦、手機、離線照舊', () => {
  const mixed = view(F({ psm: 'demo・背景工作 2 件・閒置 3 件' })).tasks
  assert.deepEqual([mixed.ok, mixed.count, mixed.idle], [true, 2, 3])
  const onlyIdle = view(F({ psm: 'demo・背景工作 0 件・閒置 1 件' })).tasks
  assert.deepEqual([onlyIdle.ok, onlyIdle.reason, onlyIdle.count, onlyIdle.idle], [true, '', 0, 1], '全部閒置：不反灰、數字 0')
  const none = view(F({ psm: 'demo・背景工作 0 件' })).tasks
  assert.deepEqual([none.ok, none.reason, none.idle], [false, TASKS_WHY.none, 0])
  const remote = view(F({ node: 'W', psm: '背景工作 0 件・閒置 2 件' })).tasks
  assert.deepEqual([remote.ok, remote.reason, remote.idle], [false, TASKS_WHY.remote, 2], '別台電腦照舊反灰')
  const phone = view(F({ psm: '背景工作 0 件・閒置 2 件' }), { ...CTX, phone: true }).tasks
  assert.deepEqual([phone.ok, phone.reason], [false, '手機看不到工作列表'])
  const off = view(F({ status: 'offline', psm: '背景工作 0 件・閒置 2 件' })).tasks
  assert.deepEqual([off.ok, off.count, off.idle], [false, 0, 0], '離線時舊的件數不算')
  assert.equal(barSlots(null).find(s => s.key === 'tasks').idle, 0)
})
