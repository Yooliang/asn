import { t } from '../i18n/t.mjs'
import { notify } from '../notice/notify.mjs'
import { friendId } from '../partner-id.mjs'
import { NOTICE_POLL_MS } from './partner-notice.mjs'

const lineOf = ({ wanted, used }) => (used ? t('chat.model_missed', { wanted, used }) : t('chat.model_missed_default', { wanted }))

export function createModelMissedPoller({ fetch, say, node, log = () => {}, intervalMs = NOTICE_POLL_MS, setTimer = setInterval }) {
  let failed = ''
  function said(row) {
    let written = false
    const to = friendId(node, row.partner_id)
    const show = msg => { written = say({ friendId: to, text: msg.text, rid: `model-missed:${row.key}:${row.wanted}` }) }
    notify('model_missed', { text: lineOf(row) }, { friendId: to, sinks: { B: { visible: () => true, show } } })
    return written
  }
  async function tick() {
    try {
      for (const row of await fetch() ?? []) if (said(row)) await fetch(row.key)
      failed = ''
    } catch (e) {
      const why = String(e?.message ?? e)
      if (why !== failed) log(`missed models: ${failed = why}`)
    }
  }
  return { tick, start: () => { void tick(); return setTimer(tick, intervalMs) } }
}
