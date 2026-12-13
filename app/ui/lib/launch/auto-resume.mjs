import { NAME_RULE_ERR } from '../mobile/mobile-launch.mjs'
// 電腦重開後自動接回夥伴（#767）：後端的結果 → 要跳的提示。每個階段只跳一次；接不回來的一定列出名字與原因。
export const AUTO_RESUME_POLL_MS = 15_000
const MAX_LISTED = 10
const NL = String.fromCharCode(10)

function failedLines(failed) {
  const rows = failed.slice(0, MAX_LISTED).map(f => `「${f.name}」：${f.reason}`)
  if (failed.length > MAX_LISTED) rows.push(`還有 ${failed.length - MAX_LISTED} 位沒列出`)
  return rows.join('\n')
}

function resumedLine(resumed) {
  const names = resumed.filter(n => typeof n === 'string' && n).slice(0, MAX_LISTED).map(n => `「${n}」`)
  if (!names.length) return ''
  const more = resumed.length > MAX_LISTED ? `，還有 ${resumed.length - MAX_LISTED} 位` : ''
  return `接回的是：${names.join('、')}${more}`
}

/** 結果 → 提示；這個階段不用跳就回 null */
export function autoResumeNotice(s) {
  if (!s || typeof s !== 'object') return null
  const resumed = Array.isArray(s.resumed) ? s.resumed.length : 0
  const failed = Array.isArray(s.failed) ? s.failed.filter(f => typeof f?.name === 'string' && typeof f?.reason === 'string') : []
  switch (s.state) {
    case 'waiting_login': return { key: 'waiting_login', title: '夥伴還沒接回來', body: 'Claude 需要重新登入。登入後會自動把夥伴接回來。' }
    case 'paused_memory': return { key: 'paused_memory', title: '夥伴還沒接回來', body: '這台電腦的空記憶體不到 3 GB，先暫停接回，記憶體夠了會繼續。' }
    case 'done': {
      if (!resumed && !failed.length) return null
      const title = resumed ? `已自動接回 ${resumed} 位夥伴` : '夥伴沒有接回來'
      // 重開機以外的原因（例如共用的終端服務中斷）：寫在最前面，本人才知道為什麼夥伴會不見
      const cause = typeof s.cause === 'string' && s.cause ? `原因：${s.cause}。` : ''
      const lead = resumed ? ['權限和原本相同，收到信就會繼續工作，也會用到額度。', resumedLine(s.resumed)].filter(Boolean).join(NL) : ''
      const rest = failed.length ? `沒有接回 ${failed.length} 位，給它們的信會先留著，最多 12 小時：\n${failedLines(failed)}` : ''
      // 接回了、但開在系統終端而不是共用的終端服務裡：講明是哪幾位，不能悄悄退回（#1867）
      const native = Array.isArray(s.native) ? s.native.filter(n => typeof n === 'string' && n) : []
      const sys = native.length ? `其中 ${native.length} 位開在系統終端，不在共用的終端服務裡：${native.slice(0, MAX_LISTED).map(n => `「${n}」`).join('、')}。要放回終端服務，請關掉那個視窗再按「喚醒」。` : ''
      const reset = Array.isArray(s.reset) ? s.reset.filter(n => typeof n === 'string' && n) : []
      const resetMore = reset.length > MAX_LISTED ? `，還有 ${reset.length - MAX_LISTED} 位` : ''
      const renamed = reset.length ? `其中 ${reset.length} 位的名字原本不合 ASN 的命名規則，接回時已改回「${reset.slice(0, MAX_LISTED).join('」、「')}」${resetMore}。要換名字，請到那個視窗改名：${NAME_RULE_ERR}。` : ''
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
