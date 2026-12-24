import { t } from '../i18n/t.mjs'
import { FAIL_PREFIX } from '../mobile/mobile-launch.mjs'
import { STUCK_TEXT, stuckSubOf, stuckViewable } from './stuck-where.mjs'

export const launchSteps = () => [t('launch_step.device'), t('launch_step.model'), t('launch_step.setup'), t('launch_step.start'), t('launch_step.report'), t('common.done')]
export const LAUNCH_ACTION_TEXT = Object.freeze({
  get chat() { return t('launch_action.chat') },
  get close() { return t('common.close') },
  get retry() { return t('launch_action.retry') },
  get roster() { return t('launch_action.roster') },
  get view() { return STUCK_TEXT.viewAction },
  get cancel() { return t('launch_action.cancel') },
})
export const LAUNCH_TITLE = Object.freeze({
  get cancelled() { return t('launch_title.cancelled') },
  get failed() { return t('launch_title.failed') },
  get timeout() { return t('launch_title.timeout') },
  get lost() { return t('launch_title.lost') },
})

const FORM = Object.freeze({
  1: { get title() { return t('launch_stage.device') }, get sub() { return t('launch_stage.device_sub') }, get subPicked() { return t('launch_stage.device_picked') }, bot: 'idle', botPicked: 'picked' },
  2: { get title() { return t('launch_stage.model') }, sub: '', bot: 'choose' },
  3: { get title() { return t('launch_stage.name') }, get sub() { return t('launch_stage.name_sub') }, bot: 'form' },
})

const RUNNING = Object.freeze({
  sending: { step: 4, get sub() { return t('launch_stage.sending') } },
  opening: { step: 4, get sub() { return t('launch_stage.opening') } },
  waiting: { step: 5, get sub() { return t('launch_stage.waiting') } },
})

export function reachedStep(prev = 4, vphase = 'sending', stopped = false) {
  if (vphase === 'done') return 6
  const running = stopped ? null : RUNNING[vphase]
  if (running) return running.step
  return prev >= 4 && prev <= 5 ? prev : 4
}

export const withReached = (prev, update) => ({ ...update, reached: reachedStep(prev?.reached, update.vphase, update.stopped) })

export const isFinalLaunch = vphase => vphase === 'done' || vphase === 'failed' || vphase === 'cancelled'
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
    return { step, tone: 'bad', bot: 'failed', title: LAUNCH_TITLE.failed, sub: t('launch_stage.failed_sub'), why, actions: ['retry', 'close'] }
  }
  if (vphase === 'cancelled') return { step, tone: 'slow', bot: 'timeout', title: LAUNCH_TITLE.cancelled, sub: t('launch_stage.cancelled_sub'), why: text, actions: ['retry', 'close'] }
  if (vphase === 'cancelling' || cancelling) return { step, tone: 'run', bot: 'sending', title: text, sub: t('launch_stage.cancelling_sub'), why: '', actions: ['close'] }
  if (vphase === 'lost') return { step, tone: 'slow', bot: 'timeout', title: LAUNCH_TITLE.lost, sub: '', why: text, actions: ['roster', ...cancel, 'close'] }
  const view = canView && stuckViewable(stuck) ? ['view'] : []
  if (stopped && stuck) return { step, tone: 'slow', bot: 'timeout', title: LAUNCH_TITLE.timeout, sub: stuckSubOf(stuck, canView), why: text, actions: [...view, ...cancel, 'roster', 'close'] }
  if (stopped) return { step, tone: 'slow', bot: 'timeout', title: LAUNCH_TITLE.timeout, sub: t('launch_stage.timeout_sub'), why: text, actions: [...cancel, 'roster', 'retry', 'close'] }
  if (stuck) return { step, tone: 'slow', bot: 'timeout', title: text, sub: stuckSubOf(stuck, canView), why: '', actions: [...view, ...cancel, 'roster', 'close'] }
  const running = RUNNING[vphase] ?? RUNNING.sending
  return { step, tone: 'run', bot: RUNNING[vphase] ? vphase : 'sending', title: text, sub: running.sub, why: '', actions: [...cancel, 'close'] }
}

export const launchStage = ({ formStep = 1, picked = false, progress = null, canView = false } = {}) =>
  (progress ? progressStage(progress, canView) : formStage(formStep, picked))
