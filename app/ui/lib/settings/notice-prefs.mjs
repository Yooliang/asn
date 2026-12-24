import { t } from '../i18n/t.mjs'
import { codedText } from '../notice/plain-errors.mjs'
export const NOTICE_API = Symbol('noticeApi')

export const NOTICE_LEVELS = Object.freeze([
  Object.freeze({ value: 'off', get label() { return t('notice_prefs.level_off') } }),
  Object.freeze({ value: 'page', get label() { return t('notice_prefs.level_page') } }),
  Object.freeze({ value: 'push', get label() { return t('notice_prefs.level_push') } }),
])

export const NOTICE_TEXT = Object.freeze({
  get signedOut() { return t('notice_prefs.signed_out') },
  get unreadable() { return t('err.account.notices_unreadable') },
  get fixedTitle() { return t('notice_prefs.fixed_title') },
  get fixedValue() { return t('notice_prefs.fixed_value') },
})

const row = (topic, label, help) => Object.freeze({ topic, get label() { return label() }, get help() { return help() } })

export const NOTICE_GROUPS = Object.freeze([
  Object.freeze({
    get title() { return t('notice_prefs.group_stuck') },
    get help() { return t('notice_prefs.levels_help') },
    rows: Object.freeze([
      row('mux_down', () => t('notice_prefs.mux_down'), () => t('notice_prefs.mux_down_help')),
      row('mux_blind', () => t('notice_prefs.mux_blind'), () => t('notice_prefs.mux_blind_help')),
      row('app_crash', () => t('notice_prefs.app_crash'), () => t('notice_prefs.app_crash_help')),
      row('misroute', () => t('notice_prefs.misroute'), () => t('notice_prefs.misroute_help')),
      row('inbox_watch', () => t('notice_prefs.inbox_watch'), () => t('notice_prefs.inbox_watch_help')),
    ]),
  }),
  Object.freeze({
    get title() { return t('notice_prefs.group_handover') },
    help: '',
    rows: Object.freeze([
      row('handoff_wait', () => t('notice_prefs.handoff_wait'), () => t('notice_prefs.handoff_wait_help')),
      row('compact', () => t('notice_prefs.compact'), () => t('notice_prefs.compact_help')),
      row('account_continued', () => t('notice_prefs.account_continued'), () => t('notice_prefs.account_continued_help')),
    ]),
  }),
  Object.freeze({
    get title() { return t('notice_prefs.group_quota_more') },
    help: '',
    rows: Object.freeze([
      row('quota', () => t('notice_prefs.quota'), () => t('notice_prefs.quota_help')),
      row('bridge', () => t('notice_prefs.bridge'), () => t('notice_prefs.bridge_help')),
    ]),
  }),
])

export const NOTICE_FIXED = Object.freeze([
  ['waiting', () => t('notice_prefs.fixed_waiting')],
  ['login', () => t('notice_prefs.fixed_login')],
  ['waiting_login', () => t('notice_prefs.fixed_waiting_login')],
  ['account_stuck', () => t('notice_prefs.fixed_account_stuck')],
  ['subscription', () => t('notice_prefs.fixed_subscription')],
  ['view', () => t('notice_prefs.fixed_view')],
  ['device_key', () => t('notice_prefs.fixed_device_key')],
  ['node_mismatch', () => t('notice_prefs.fixed_node_mismatch')],
  ['new_device', () => t('notice_prefs.fixed_new_device')],
  ['forward_stuck', () => t('notice_prefs.fixed_forward_stuck')],
  ['outbox_bad', () => t('notice_prefs.fixed_outbox_bad')],
  ['no_plugin', () => t('notice_prefs.fixed_no_plugin')],
  ['web_login', () => t('notice_prefs.fixed_web_login')],
].map(Object.freeze))

export const noticeFixedLabel = () => t('notice_prefs.fixed_label', { count: NOTICE_FIXED.length })
export const noticeFixedHelp = () => t('notice_prefs.fixed_help', { list: NOTICE_FIXED.map(([, name]) => name()).join(t('common.list_separator')) })

export const noticeOptions = (row, busy) => NOTICE_LEVELS.map(o => ({ ...o, disabled: !!busy, title: '' }))

export function noticePrefsState(ref, api) {
  const levels = ref(null), busy = ref(''), failed = ref(''), msg = ref('')
  const say = e => codedText(e) || String(e?.message ?? e ?? '').trim() || NOTICE_TEXT.unreadable
  const take = items => {
    if (!Array.isArray(items)) throw new Error(NOTICE_TEXT.unreadable)
    levels.value = Object.fromEntries(items.map(i => [i.topic, i.level]))
  }
  const load = async () => {
    failed.value = ''; msg.value = ''
    try { take(await api.getNoticePrefs()) } catch (e) { levels.value = null; msg.value = say(e) }
  }
  const pick = async ({ topic, level }) => {
    if (busy.value || !levels.value || levels.value[topic] === level) return
    busy.value = topic; failed.value = ''; msg.value = ''
    try { take(await api.setNoticePref(topic, level)) } catch (e) { failed.value = topic; msg.value = say(e) } finally { busy.value = '' }
  }
  return { levels, busy, failed, msg, load, pick, say }
}
