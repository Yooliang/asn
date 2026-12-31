import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { FAILED_TITLE, LAUNCH_ACTION_TEXT, LAUNCH_STEPS, LOST_TITLE, TIMEOUT_TITLE, dialogWatching, isFinalLaunch, launchStage, reachedStep, withReached } from '../../ui/lib/launch/launch-stage.mjs'
import { collectLaunchFailures, collectLaunchModelUsed } from '../../ui/lib/partner/partner-launch-notify.mjs'
import { launchFormError, launchPickError, launchProgressView, termUnnamed } from '../../ui/lib/mobile/mobile-launch.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'
import { applyLaunchStuck } from '../../ui/lib/partner/partner.mjs'
import { NOT_SEEN_TEXT } from '../../ui/lib/mobile/launch-track.mjs'
import { LOST_TEXT } from '../../ui/lib/partner/partner-ops.mjs'

const run = updates => updates.reduce((p, u) => ({ ...p, ...u, reached: reachedStep(p.reached, u.vphase, u.stopped) }), { reached: 4, stopped: false })
const of = (row, appeared = false) => { const v = launchProgressView(row, appeared, '小書'); return { vphase: v.phase, text: v.text } }
const stageOf = (...updates) => launchStage({ progress: run(updates) })

test('#2739 步驟名稱照擁有者那一行', () => {
  assert.deepEqual([...LAUNCH_STEPS], ['設備', '模型', '設定', '啟動', '回報', '完成'])
  assert.equal(LAUNCH_ACTION_TEXT.close, '關閉', '#1800 留框的進度：按鈕文字只能是「關閉」')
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

test('#2739 對話框還在等的那一筆背景不搶；關掉、停止等待或換一筆就交回背景', () => {
  const dlg = (open, stopped = false) => ({ open, progress: { id: 'L1', vphase: 'waiting', stopped } })
  assert.equal(dialogWatching(dlg(true), 'L1'), true)
  assert.equal(dialogWatching(dlg(false), 'L1'), false)
  assert.equal(dialogWatching(dlg(true, true), 'L1'), false, '逾時或查不到停手之後由背景接手')
  assert.equal(dialogWatching(dlg(true), 'L2'), false)
  assert.equal(dialogWatching({ open: true, progress: null }, 'L1'), false)
  assert.deepEqual(['done', 'failed', 'waiting', 'lost'].map(isFinalLaunch), [true, true, false, false])
})

function pageFunction(file, head) {
  const src = fs.readFileSync(new URL(`../../ui/pages/list/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const from = src.indexOf(head), to = src.indexOf('\n}\n', from)
  assert.ok(from >= 0 && to > from, `找不到 ${head}`)
  return src.slice(from, to + 2)
}

const FAILED_ROW = { id: 'L1', status: 'failed', detail: '找不到資料夾' }
const OK_ROW = { id: 'L1', status: 'ok', model_used: 'gemini-4' }

function deskLaunch(row = FAILED_ROW) {
  const entry = { id: 'L1', node: 'Q', name: '小書' }
  const launchTrack = { value: [entry] }
  const partnerDlg = { open: true, progress: { id: 'L1', vphase: 'sending', reached: 4, stopped: false } }
  const notices = []
  let report, answer
  const deps = {
    launchTrack, partnerDlg, applyLaunchStuck, withReached, isFinalLaunch, dialogWatching, collectLaunchFailures, collectLaunchModelUsed, termUnnamed, t,
    launchFailedNoticeText: name => `失敗 ${name}`, showLaunchNotice: v => notices.push(v), showLaunchOkToast: v => notices.push(`開好 ${v.name}`),
    trackLaunch: (t, { onUpdate }) => { report = onUpdate; return Promise.resolve(false) },
    launchApi: { launchers: () => new Promise(resolve => { answer = () => resolve({ launches: [row] }) }) },
    friends: { value: [] }, remoteLaunchers: { value: {} }, core: { friends: new Map() }, resolveTyped: () => null, launchUnseen: { started() {}, gaveUp() {} },
    launchPending: { value: [] }, resolvePending: () => [], findInvisibleLaunchTimeouts: () => [], info: { node: 'ME' },
  }
  const load = (file, head, name) => new Function(...Object.keys(deps), `let followSeq = 0\nlet paintSeq = 0\n${pageFunction('ads-terms.mjs', 'function dropCancelledLaunch(')}\n${pageFunction(file, head)}\nreturn ${name}`)(...Object.values(deps))
  load('ads-terms.mjs', 'function followPartnerLaunch(', 'followPartnerLaunch')(entry, deps.launchApi)
  const pollLaunchResults = load('buddy-menu.mjs', 'async function pollLaunchResults()', 'pollLaunchResults')
  const poll = () => {
    answer = null
    const done = pollLaunchResults()
    return { arrive: async () => { answer?.(); await done } }
  }
  return { partnerDlg, notices, report: v => report(v), poll }
}

test('#2739 對話框看過失敗之後按再試一次，背景下一輪不再跳同一筆', async () => {
  const d = deskLaunch()
  d.report({ vphase: 'failed', text: '沒開起來' })
  d.partnerDlg.progress = null
  await d.poll().arrive()
  assert.deepEqual(d.notices, [])
})

test('#2739 查詢還在路上時結果先到對話框，回應回來也不再跳', async () => {
  const d = deskLaunch()
  const pending = d.poll()
  d.report({ vphase: 'failed', text: '沒開起來' })
  d.partnerDlg.progress = null
  await pending.arrive()
  assert.deepEqual(d.notices, [])
})

test('#2739 對話框停止等待後由背景接手，失敗或開好各只跳一次', async () => {
  for (const [row, notice] of [[FAILED_ROW, '失敗 小書'], [OK_ROW, '開好 小書']]) {
    const d = deskLaunch(row)
    d.report({ vphase: 'waiting', text: NOT_SEEN_TEXT, stopped: true })
    await d.poll().arrive()
    await d.poll().arrive()
    assert.deepEqual(d.notices, [notice])
  }
})

test('#4291 第 17 項：開新夥伴對話框關掉後那台回報失敗或開好，背景照樣各跳一次（關框後的追蹤不搶走 launchTrack）', async () => {
  for (const [row, notice, vphase] of [[FAILED_ROW, '失敗 小書', 'failed'], [OK_ROW, '開好 小書', 'ok']]) {
    const d = deskLaunch(row)
    d.partnerDlg.open = false
    d.report({ vphase, text: '' })
    await d.poll().arrive()
    await d.poll().arrive()
    assert.deepEqual(d.notices, [notice])
  }
})
