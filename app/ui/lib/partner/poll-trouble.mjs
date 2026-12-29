import { POLL_FAIL_MAX } from '../mobile/mobile-setup.mjs'
import { rawMessage } from '../notice/plain-errors.mjs'
import { t } from '../i18n/t.mjs'

export const pollFailText = () => t('common.progress_unknown')

const TAKEN = ['taken', 'ok', 'unconfirmed']

export function createPollMemory() {
  const m = {
    last: null, fails: 0, why: '',
    async read(query) {
      try {
        const row = (await query()) ?? null
        m.last = row ?? m.last
        m.fails = 0
        return row
      } catch (e) {
        m.fails++
        m.why = rawMessage(e).trim() || '原因不明'
        return m.last
      }
    },
    blind: () => m.fails > 0 && TAKEN.includes(m.last?.status),
    trouble: () => (m.fails >= POLL_FAIL_MAX ? pollFailText() : ''),
    note: text => (m.blind() && m.trouble() ? `${text}・${m.trouble()}` : text),
  }
  return m
}
