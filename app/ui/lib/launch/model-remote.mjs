import { claudeChoices } from './model-choices.mjs'
import { BUSY_NOTE } from './model-switch.mjs'
import { runPartnerOp } from '../partner/partner-ops-ui.mjs'

export const OLD_COMPUTER_NOTE = '那台電腦的 ASN 還不能換思考強度，更新後就會出現。'
const FAIL_HEAD = /^沒有成功：/
export const noInfoReason = v => ((v?.phase === 'done' ? '' : String(v?.text ?? '')) || '讀不到那個視窗目前的模型').replace(FAIL_HEAD, '')

export function remoteState(info) {
  const viaPlugin = info?.mod_installed === true
  const known = info != null && Object.hasOwn(info, 'effort')
  const choices = {
    ...claudeChoices({ model: info?.model, effort: info?.effort, viaPlugin, ownWindow: info?.opened_by === 'user' }),
    ...(known ? {} : { efforts: [], modelNote: OLD_COMPUTER_NOTE }),
  }
  const idle = viaPlugin || info?.status === 'idle'
  return { state: idle ? 'ready' : 'busy', reason: idle ? '' : BUSY_NOTE, choices }
}

export function createRemoteModelSwitcher({ api, run = runPartnerOp } = {}) {
  return {
    async query(friend, { signal } = {}) {
      const v = await run(api, friend, 'info', {}, { cancelled: () => signal?.aborted === true })
      if (v?.phase === 'done' && v.result) return remoteState(v.result)
      return { state: 'none', reason: noInfoReason(v), choices: null }
    },
    request: ({ model = '', effort = '' }) => ({ op: 'model', input: { model, effort } }),
  }
}
