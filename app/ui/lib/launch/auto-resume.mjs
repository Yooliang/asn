import { t } from '../i18n/t.mjs'
import { NAME_RULE_ERR } from '../mobile/mobile-launch.mjs'
// 電腦重開後自動接回夥伴（#767）：後端的結果 → 要跳的提示。每個階段只跳一次；接不回來的一定列出名字與原因。
export const AUTO_RESUME_POLL_MS = 15_000
const MAX_LISTED = 10
const NL = String.fromCharCode(10)

function failedLines(failed) {
  const rows = failed.slice(0, MAX_LISTED).map(f => t('auto_resume.failed_line', { name: f.name, reason: f.reason }))
  if (failed.length > MAX_LISTED) rows.push(t('auto_resume.not_listed', { n: failed.length - MAX_LISTED }))
  return rows.join('\n')
}

function resumedLine(resumed) {
  const names = resumed.filter(n => typeof n === 'string' && n).slice(0, MAX_LISTED).map(n => t('common.quoted', { item: n }))
  if (!names.length) return ''
  const more = resumed.length > MAX_LISTED ? t('auto_resume.more', { n: resumed.length - MAX_LISTED }) : ''
  return t('auto_resume.names', { names: names.join(t('common.list_separator')), more })
}

/** 結果 → 提示；這個階段不用跳就回 null */
export function autoResumeNotice(s) {
  if (!s || typeof s !== 'object') return null
  const resumed = Array.isArray(s.resumed) ? s.resumed.length : 0
  const failed = Array.isArray(s.failed) ? s.failed.filter(f => typeof f?.name === 'string' && typeof f?.reason === 'string') : []
  switch (s.state) {
    case 'waiting_login': return { key: 'waiting_login', title: t('auto_resume.not_yet'), body: t('auto_resume.sign_in') }
    case 'paused_memory': return { key: 'paused_memory', title: t('auto_resume.not_yet'), body: t('auto_resume.memory') }
    case 'done': {
      if (!resumed && !failed.length) return null
      const title = resumed ? t('auto_resume.done', { count: resumed }) : t('auto_resume.none')
      // 重開機以外的原因（例如共用的終端服務中斷）：寫在最前面，本人才知道為什麼夥伴會不見
      const cause = typeof s.cause === 'string' && s.cause ? t('auto_resume.cause', { cause: s.cause }) : ''
      const lead = resumed ? [t('auto_resume.lead'), resumedLine(s.resumed)].filter(Boolean).join(NL) : ''
      const rest = failed.length ? t('auto_resume.failed', { n: failed.length, list: failedLines(failed) }) : ''
      // 接回了、但開在系統終端而不是共用的終端服務裡：講明是哪幾位，不能悄悄退回（#1867）
      const native = Array.isArray(s.native) ? s.native.filter(n => typeof n === 'string' && n) : []
      const sys = native.length ? t('auto_resume.system_terminal', { n: native.length, names: native.slice(0, MAX_LISTED).map(n => t('common.quoted', { item: n })).join(t('common.list_separator')) }) : ''
      const reset = Array.isArray(s.reset) ? s.reset.filter(n => typeof n === 'string' && n) : []
      const resetMore = reset.length > MAX_LISTED ? t('auto_resume.more', { n: reset.length - MAX_LISTED }) : ''
      const renamed = reset.length ? t('auto_resume.renamed', { n: reset.length, names: reset.slice(0, MAX_LISTED).map(n => t('common.quoted', { item: n })).join(t('common.list_separator')), more: resetMore, rule: NAME_RULE_ERR }) : ''
      return { key: `done:${s.cause ?? ''}:${resumed}:${failed.length}:${native.length}:${reset.length}`, title, body: [cause, lead, sys, renamed, rest].filter(Boolean).join('\n') }
    }
    default: return null
  }
}

/** 結果是不是終端服務中斷後的接回：後端只有這條路會寫 cause 欄位（重開機的結果檔沒有，見 auto_resume.rs 的 Status） */
export const isMuxCrashResult = s => typeof s?.cause === 'string' && s.cause !== ''

/** 提示框上要不要放記錄檔路徑：接回相關的提示（hideLogPath）不放，其他提示照舊 */
export const launchNoticeLogPath = (notice, logPath) => (notice?.hideLogPath ? '' : logPath || '')

/** 定時查；查失敗（舊版後端沒有這個命令）就略過這一輪 */
export function createAutoResumePoller({ fetch, show, log = () => {}, intervalMs = AUTO_RESUME_POLL_MS, setTimer = setInterval }) {
  let seen = ''
  async function tick() {
    try {
      const s = await fetch()
      const n = autoResumeNotice(s)
      if (n && n.key !== seen) {
        seen = n.key
        if (isMuxCrashResult(s)) {
          // 終端服務中斷後的接回（#1895）：結果由雲端寄到通知頁，電腦版不跳框；摘要留在 ui.log，不能無聲略過
          log(`接回結果已改由通知頁呈現，電腦版不再跳出提示框。摘要：${n.title}｜${n.body.replace(/\n/g, '；')}`)
          return
        }
        // 重開機後的接回：目前沒有通知（#2027），框是唯一的提示，先保留；記錄檔路徑不放在框上
        show({ title: n.title, body: n.body, hideLogPath: true })
      }
    } catch { /* 下一輪再查 */ }
  }
  return { tick, start: () => setTimer(tick, intervalMs) }
}
