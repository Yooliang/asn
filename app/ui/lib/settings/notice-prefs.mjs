import { t } from '../i18n/t.mjs'

export const NOTICE_API = Symbol('noticeApi')

export const NOTICE_LEVELS = Object.freeze([
  Object.freeze({ value: 'off', label: '關' }),
  Object.freeze({ value: 'page', label: '只進通知頁' }),
  Object.freeze({ value: 'push', label: '跳鎖屏' }),
])

export const NOTICE_TEXT = Object.freeze({
  signedOut: '登入帳號後才能調整通知，到「個人」登入。',
  unreadable: '通知設定暫時讀不到，請稍後再試',
  fixedTitle: '一定會通知',
  fixedValue: '不能調整',
})

const row = (topic, label, help) => Object.freeze({ topic, label, help })

export const NOTICE_GROUPS = Object.freeze([
  Object.freeze({
    title: '卡住',
    help: '關：不寄。只進通知頁：寄到通知頁，手機不跳鎖屏。跳鎖屏：同時在手機鎖屏跳出。這是帳號的設定，所有設備一起改。',
    rows: Object.freeze([
      row('mux_down', '終端服務中斷與接回', '終端服務中斷，以及自動接回做完後回報接回了哪幾位（整台重開機後、夥伴的程式意外關閉時也是）。'),
      row('mux_blind', '看不到終端服務', 'ASN 大約 5 分鐘看不到終端服務的狀態。'),
      row('app_crash', 'ASN 意外關閉後重開', '電腦上的 ASN 意外關閉後重新開啟，同一台每小時最多 2 則。'),
      row('misroute', '信轉交錯視窗', '收發室把信轉交錯了視窗。'),
      row('mail_undone', '夥伴有信沒處理完', '信交給夥伴好幾次都沒做完、積了好幾天沒處理，或等回覆的信很久沒回。'),
      row('inbox_watch', '給設備的信沒送到', '設備在線上，寄給它的信卻一直沒送到：卡住、還卡著、恢復了各寄一則。'),
    ]),
  }),
  Object.freeze({
    title: '交接與帳號',
    help: '',
    rows: Object.freeze([
      row('handoff_wait', '換班接手等太久', '換班接手在等前任把手上的工作做完，等太久了。'),
      row('compact', '對話壓縮太多次', '夥伴的對話壓縮很多次又快滿了：已自動交接，或提醒你請它交接。'),
      row('account_continued', '已替你按繼續換帳號', '夥伴停在換帳號的畫面，ASN 已經替你按繼續。'),
    ]),
  }),
  Object.freeze({
    title: '額度與其他',
    help: '',
    rows: Object.freeze([
      row('quota', 'Claude 額度用完、信件暫扣', 'Claude 額度用完開始扣住信件，或扣住的信到了上限。'),
      Object.freeze({ topic: 'line_push_quota', get label() { return t('settings.notice_line_push_quota_label') }, get help() { return t('settings.notice_line_push_quota_help') } }),
      row('bridge', '收發室回覆給你的話', '收發室有話要回給寄信的人，例如轉交失敗、回信沒送出。'),
    ]),
  }),
])

export const NOTICE_FIXED = Object.freeze([
  ['waiting', '夥伴在等你回答或處理'],
  ['login', 'Claude 登入失效'],
  ['waiting_login', '夥伴視窗要重新登入'],
  ['account_stuck', '換帳號卡住要你去選'],
  ['subscription', 'Claude 訂閱失效'],
  ['view', '別台開始看或操作夥伴畫面'],
  ['device_key', '別台設備第一次連線或金鑰變了'],
  ['node_mismatch', '雲端代理的設定和金鑰對不上'],
  ['new_device', '新設備連上、可能要取代舊設備'],
  ['forward_stuck', '信件轉交連續被擋'],
  ['outbox_bad', '回信寄件匣壞了'],
  ['no_plugin', '夥伴視窗沒有接上外掛'],
  ['web_login', '新的瀏覽器第一次登入帳號'],
].map(Object.freeze))

export const noticeFixedLabel = () => `要你動手與安全類共 ${NOTICE_FIXED.length} 種`
export const noticeFixedHelp = () => NOTICE_FIXED.map(([, name]) => name).join('、') + '。'

export const noticeOptions = (row, busy) => NOTICE_LEVELS.map(o => ({ ...o, disabled: !!busy, title: '' }))

export function noticePrefsState(ref, api) {
  const levels = ref(null), busy = ref(''), failed = ref(''), msg = ref('')
  const say = e => String(e?.message ?? e ?? '').trim() || NOTICE_TEXT.unreadable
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
