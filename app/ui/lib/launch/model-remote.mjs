import { claudeChoices } from './model-choices.mjs'
import { OP_FAIL_HEAD, runPartnerOp } from '../partner/partner-ops-ui.mjs'
import { t } from '../i18n/t.mjs'

const bareReason = text => (text.startsWith(OP_FAIL_HEAD) ? text.slice(OP_FAIL_HEAD.length) : text)
export const noInfoReason = v => bareReason((v?.phase === 'done' ? '' : String(v?.text ?? '')) || t('model.remote_unread'))

export function remoteState(info) {
  const viaPlugin = info?.mod_installed === true
  const known = info != null && Object.hasOwn(info, 'effort')
  const choices = {
    ...claudeChoices({ model: info?.model, effort: info?.effort, viaPlugin, ownWindow: info?.opened_by === 'user' }),
    ...(known ? {} : { efforts: [], modelNote: t('model.old_computer') }),
  }
  const idle = viaPlugin || info?.status === 'idle'
  return { state: idle ? 'ready' : 'busy', reason: idle ? '' : t('model.wait_idle'), choices }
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
