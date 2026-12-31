import { FAIL_PREFIX } from '../mobile/mobile-launch.mjs'
import { STUCK_TEXT, stuckSubOf, stuckViewable } from './stuck-where.mjs'
import { t } from '../i18n/t.mjs'

export const LAUNCH_STEPS = Object.freeze(['設備', '模型', '設定', '啟動', '回報', '完成'])
export const LAUNCH_ACTION_TEXT = Object.freeze({ chat: '開始對話', close: '關閉', retry: '再試一次', roster: '看名單', view: STUCK_TEXT.viewAction, cancel: '取消這次開窗' })
export const CANCELLED_TITLE = '已取消這次開窗'
export const FAILED_TITLE = '沒有啟動成功'
export const TIMEOUT_TITLE = '等太久了，還沒確認開好'
export const LOST_TITLE = '還沒確認開好'

const FORM = Object.freeze({
  1: { title: '要開在哪一台設備？', sub: '夥伴會開在你選的那台設備上', subPicked: '選好了，下一步挑模型', bot: 'idle', botPicked: 'picked' },
  2: { title: '要用哪個模型？', sub: '', bot: 'choose' },
  3: { title: '幫它取個名字', sub: '想先交代的事，寫在第一句話', bot: 'form' },
})

const RUNNING = Object.freeze({
  sending: { step: 4, sub: '小機器人正在把話帶過去' },
  opening: { step: 4, sub: '它醒了，正在把視窗打開' },
  waiting: { step: 5, sub: '快好了，再等一下下' },
})

export function reachedStep(prev = 4, vphase = 'sending', stopped = false) {
  if (vphase === 'done') return 6
  const running = stopped ? null : RUNNING[vphase]
  if (running) return running.step
  return prev >= 4 && prev <= 5 ? prev : 4
}

export const withReached = (prev, update) => ({ ...update, reached: reachedStep(prev?.reached, update.vphase, update.stopped) })

export const isFinalLaunch = vphase => vphase === 'done' || vphase === 'failed' || vphase === 'cancelled' || vphase === 'unnamed'
export const dialogWatching = (dialog, id) => !!dialog?.open && dialog.progress?.id === id && !dialog.progress.stopped

export const launchChips = ({ device = '', vendor = '', model = '', name = '' } = {}) =>
  [device, [vendor, model].filter(Boolean).join('・'), name.trim()].filter(Boolean)

function formStage(step, picked) {
  const f = FORM[step] ?? FORM[1]
  return {
    step: FORM[step] ? step : 1, tone: 'now', why: '', actions: [],
    title: f.title,
    sub: picked && f.subPicked ? f.subPicked : f.sub,
    bot: picked && f.botPicked ? f.botPicked : f.bot,
  }
}

function progressStage({ vphase, text = '', stopped = false, reached = 4, stuck = '', canCancel = false, cancelling = false }, canView = false) {
  const cancel = canCancel && !cancelling ? ['cancel'] : []
  const step = reachedStep(reached, vphase, stopped)
  if (vphase === 'done') return { step, tone: 'done', bot: 'done', title: text, sub: '', why: '', actions: ['chat', 'close'] }
  if (vphase === 'failed') {
    const why = text.startsWith(FAIL_PREFIX) ? text.slice(FAIL_PREFIX.length) : text
    return { step, tone: 'bad', bot: 'failed', title: FAILED_TITLE, sub: '回到前面改一下就好，填過的都還在', why, actions: ['retry', 'close'] }
  }
  if (vphase === 'unnamed') return { step, tone: 'slow', bot: 'timeout', title: t('launch.term_unnamed_title'), sub: '', why: text, actions: ['roster', 'close'] }
  if (vphase === 'cancelled') return { step, tone: 'slow', bot: 'timeout', title: CANCELLED_TITLE, sub: '填過的都還在，改一下就能再試一次', why: text, actions: ['retry', 'close'] }
  if (vphase === 'cancelling' || cancelling) return { step, tone: 'run', bot: 'sending', title: text, sub: '那台電腦回報結果後，這裡會直接顯示', why: '', actions: ['close'] }
  if (vphase === 'lost') return { step, tone: 'slow', bot: 'timeout', title: LOST_TITLE, sub: '', why: text, actions: ['roster', ...cancel, 'close'] }
  const view = canView && stuckViewable(stuck) ? ['view'] : []
  if (stopped && stuck) return { step, tone: 'slow', bot: 'timeout', title: TIMEOUT_TITLE, sub: stuckSubOf(stuck, canView), why: text, actions: [...view, ...cancel, 'roster', 'close'] }
  if (stopped) return { step, tone: 'slow', bot: 'timeout', title: TIMEOUT_TITLE, sub: '那台設備可能正忙，或剛好睡著了', why: text, actions: [...cancel, 'roster', 'retry', 'close'] }
  if (stuck) return { step, tone: 'slow', bot: 'timeout', title: text, sub: stuckSubOf(stuck, canView), why: '', actions: [...view, ...cancel, 'roster', 'close'] }
  const running = RUNNING[vphase] ?? RUNNING.sending
  return { step, tone: 'run', bot: RUNNING[vphase] ? vphase : 'sending', title: text, sub: running.sub, why: '', actions: [...cancel, 'close'] }
}

export const launchStage = ({ formStep = 1, picked = false, progress = null, canView = false } = {}) =>
  (progress ? progressStage(progress, canView) : formStage(formStep, picked))
