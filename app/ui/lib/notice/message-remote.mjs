const remoteRow = (level, priority) => (key, adjustable, when = '後台寄，見 docs/通知種類.md 表一') => Object.freeze({
  key, remote: true, adjustable, place: ['D'], also: [], entry: '', background: '', backend: key,
  level, priority, seconds: 0, text: '', slots: {}, when,
})

const PUSHED = remoteRow('warn', 80)
const PAGED = remoteRow('info', 50)

export const REMOTE_MESSAGES = Object.freeze([
  PAGED('inbox_watch', true),
  PAGED('misroute', true),
  PAGED('mux_down', true),
  PAGED('mux_blind', true),
  PUSHED('app_crash', true),
  PAGED('compact', true),
  PUSHED('handoff_wait', true),
  PAGED('login', false),
  PUSHED('waiting_login', false),
  PUSHED('account_stuck', false),
  PUSHED('account_continued', true),
  PUSHED('subscription', false),
  PAGED('quota', true),
  PAGED('device_key', false),
  PAGED('node_mismatch', false),
  PAGED('new_device', false),
  PAGED('bridge', true),
  PUSHED('forward_stuck', false),
  PAGED('outbox_bad', false),
  PAGED('no_plugin', false),
  PAGED('mail_undone', true),
  PAGED('line_push_quota', true),
  PUSHED('web_login', false),
])
