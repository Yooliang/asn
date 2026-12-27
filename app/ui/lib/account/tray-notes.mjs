import { t } from '../i18n/t.mjs'
import { engineLabel } from '../roster/tabs.mjs'
import { rosterQuota } from './account-roster.mjs'
import { ringLevel } from './quota-ring.mjs'

const windowText = b => {
  const low = Boolean(b.reset) && ringLevel(b.pct) !== 'ok'
  return t(low ? 'tray.quota_low' : 'tray.quota_window', { name: b.label, pct: b.pct, reset: b.reset })
}

export function trayQuotaLines(rows, now = Date.now()) {
  return (Array.isArray(rows) ? rows : []).filter(r => r?.current === true && r.vendor).flatMap(r => {
    const quota = rosterQuota({ ...r, nodes: [{ node: '', current: true }] }, { now })
    if (!quota.known || quota.stale) return []
    return [t('tray.quota_line', { vendor: engineLabel(r.vendor), windows: quota.bars.map(windowText).join(t('tray.quota_separator')) })]
  })
}

export const FIRST_READ_MS = 60_000

export function createTrayNotes({ watch, ref, api, waiting, changed, later = setTimeout, log = (...a) => console.info(...a) }) {
  const quota = ref([])
  const refresh = async () => {
    try { quota.value = trayQuotaLines(await api.localQuota()) } catch (e) {
      quota.value = []
      log('[ASN] tray notes: local quota unreadable', String(e?.message ?? e))
    }
  }
  const send = () => api.setNotes(waiting(), [...quota.value]).catch(e => log('[ASN] tray notes: not updated', String(e?.message ?? e)))
  watch(changed, () => void refresh(), { immediate: true })
  later(() => void refresh(), FIRST_READ_MS)
  watch(() => [waiting(), ...quota.value].join('\n'), () => void send())
  return { quota, refresh }
}
