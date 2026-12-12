import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FAILED_TITLE, LAUNCH_STEPS, LOST_TITLE, TIMEOUT_TITLE, dialogClaim, launchStage, reachedStep } from '../../ui/lib/launch/launch-stage.mjs'
import { launchFormError, launchPickError, launchProgressView } from '../../ui/lib/mobile/mobile-launch.mjs'
import { NOT_SEEN_TEXT } from '../../ui/lib/mobile/launch-track.mjs'
import { LOST_TEXT } from '../../ui/lib/partner/partner-ops.mjs'

const run = updates => updates.reduce((p, u) => ({ ...p, ...u, reached: reachedStep(p.reached, u.vphase, u.stopped) }), { reached: 4, stopped: false })
const of = (row, appeared = false) => { const v = launchProgressView(row, appeared, '小書'); return { vphase: v.phase, text: v.text } }
const stageOf = (...updates) => launchStage({ progress: run(updates) })

test('#2739 步驟名稱照擁有者那一行', () => {
  assert.deepEqual([...LAUNCH_STEPS], ['設備', '模型', '設定', '啟動', '回報', '完成'])
})

test('#2739 第 1～3 步：標題與機器人姿勢跟著步驟走，選好設備就醒過來', () => {
  const pick = o => { const s = launchStage(o); return [s.step, s.bot, s.title] }
  assert.deepEqual(pick({ formStep: 1 }), [1, 'idle', '要開在哪一台設備？'])
  assert.deepEqual(pick({ formStep: 1, picked: true }), [1, 'picked', '要開在哪一台設備？'])
  assert.deepEqual(pick({ formStep: 2, picked: true }), [2, 'choose', '要用哪個模型？'])
  assert.deepEqual(pick({ formStep: 3 }), [3, 'form', '幫它取個名字'])
})

test('#2739 後台階段對到第幾步：發送與啟動中是第 4 步、開好等上線是第 5 步、出現在名單是第 6 步', () => {
  const cases = [[of(null), 4, 'sending'], [of({ status: 'taken' }), 4, 'opening'], [of({ status: 'ok' }), 5, 'waiting'], [of({ status: 'unconfirmed' }), 5, 'waiting']]
  for (const [u, step, bot] of cases) {
    const s = stageOf(u)
    assert.deepEqual([s.step, s.bot, s.tone, s.actions], [step, bot, 'run', ['close']], u.text)
    assert.equal(s.title, u.text, '標題就是進度句，不另寫一套')
  }
  const done = stageOf(of({ status: 'ok' }), of({ status: 'ok' }, true))
  assert.deepEqual([done.step, done.tone, done.bot, done.actions], [6, 'done', 'done', ['chat', 'close']])
  assert.match(done.title, /「小書」已經開好了/)
})

test('#2739 失敗停在當時那一步，原因放在下面，只給再試一次和關閉', () => {
  const s = stageOf(of({ status: 'taken' }), of({ status: 'failed', detail: '找不到資料夾' }))
  assert.deepEqual([s.step, s.tone, s.bot, s.title, s.why, s.actions], [4, 'bad', 'failed', FAILED_TITLE, '找不到資料夾', ['retry', 'close']])
  assert.equal(stageOf({ vphase: 'failed', text: '這台沒有可用的終端' }).why, '這台沒有可用的終端', '本機開窗丟的字沒有前綴，整句照放')
})

test('#2739 逾時停在當時等的那一步：還在啟動就停第 4 步，等上線就停第 5 步', () => {
  const late = { vphase: 'waiting', text: NOT_SEEN_TEXT, stopped: true }
  const atStart = stageOf(of({ status: 'taken' }), late)
  assert.deepEqual([atStart.step, atStart.tone, atStart.bot], [4, 'slow', 'timeout'])
  const atReport = stageOf(of({ status: 'ok' }), late)
  assert.deepEqual([atReport.step, atReport.title, atReport.why, atReport.actions], [5, TIMEOUT_TITLE, NOT_SEEN_TEXT, ['roster', 'retry', 'close']])
})

test('#2739 到上限時只是查不到：寫還沒確認開好，不給再試一次', () => {
  const s = stageOf(of({ status: 'ok' }), { vphase: 'lost', text: LOST_TEXT, stopped: true })
  assert.deepEqual([s.step, s.title, s.why, s.actions], [5, LOST_TITLE, LOST_TEXT, ['roster', 'close']])
  assert.ok(!s.actions.includes('retry'))
})

test('#2739 第 2 步只擋設備與模型的問題，名字和資料夾留到第 3 步', () => {
  const f = { node: 'Q', profile: 'claude', cwd: '', name: '', first: '' }, ok = { ok: true }
  assert.equal(launchPickError(f, ok), '')
  assert.equal(launchFormError(f, ok), '請選工作資料夾')
  assert.equal(launchPickError({ ...f, node: '' }, ok), '請先選一台設備')
  assert.equal(launchFormError({ ...f, node: '' }, ok), '請先選一台設備')
})

test('#2739 對話框還沒把結果顯示出來的那一筆留在追蹤清單，看到結果才算通知過', () => {
  const dlg = (vphase, open) => ({ open, progress: { id: 'L1', vphase } })
  assert.equal(dialogClaim(dlg('waiting', true), 'L1'), 'watching')
  assert.equal(dialogClaim(dlg('waiting', false), 'L1'), 'none')
  assert.equal(dialogClaim(dlg('failed', true), 'L1'), 'shown')
  assert.equal(dialogClaim(dlg('done', false), 'L1'), 'shown')
  assert.equal(dialogClaim(dlg('waiting', true), 'L2'), 'none')
  assert.equal(dialogClaim({ open: true, progress: null }, 'L1'), 'none')
})
