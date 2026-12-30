import { t } from '../i18n/t.mjs'

const n = v => (Number.isInteger(v) && v > 0 ? v : 0)

export function closeLines(c) {
  if (!c) return [t('logout.count_unknown')]
  const open = n(c.open), busy = n(c.busy), other = n(c.other)
  const first = !open ? !other && t('logout.count_none') : busy ? t('logout.count_busy', { open, busy }) : t('logout.count', { open })
  return [first, n(c.pi) && t('logout.count_pi', { n: n(c.pi) }), other && t('logout.count_terminal', { n: other }), n(c.outside) && t('logout.count_outside', { n: n(c.outside) })].filter(Boolean)
}

export function logoutCloseState({ ref, computed }, api) {
  const on = ref(true), counting = ref(false), found = ref(null)
  const lines = computed(() => {
    if (!on.value) return [t('logout.keep_note')]
    return [...(counting.value ? [t('logout.counting')] : closeLines(found.value)), t('logout.close_note')]
  })
  let turn = 0
  const look = async () => {
    const mine = ++turn
    on.value = true; counting.value = true; found.value = null
    try {
      const got = await api.logoutPartners()
      if (mine === turn) found.value = got ?? null
    } catch (e) {
      console.info('[ASN] logout partners unread', String(e?.message ?? e))
    } finally {
      if (mine === turn) counting.value = false
    }
  }
  return { on, lines, look }
}
