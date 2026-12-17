import { cleanupLines } from './line_cleanup.mjs'
import { mergeBackOnce } from './line_merge_back.mjs'
import { autoReleaseOnce, lineTagOnce, ownLogin, realTagCheck } from './release_auto.mjs'
import { RELEASE_LINE_ENABLED } from './release_line.mjs'

const PRIORITY = ['tagged', 'merged', 'error', 'blocked', 'waiting', 'would-merge', 'would-redo', 'would-open', 'redone', 'opened', 'closed', 'idle']

export function releaseOnce({ git, gh, log, dryRun = false, lineEnabled = RELEASE_LINE_ENABLED, tagCheck = realTagCheck({ git, gh, lineEnabled }), authors = null }) {
  const allowed = authors ?? [ownLogin(gh)].filter(Boolean)
  const results = []
  const step = (name, run) => {
    let r
    try { r = run() } catch (e) { r = { status: 'error', text: `${name}出錯：${e.message}` } }
    results.push(r)
    return r
  }
  const common = { git, gh, log, dryRun, authors: allowed }
  step('版號合回主線', () => mergeBackOnce(common))
  if (lineEnabled) {
    const line = step('發版線打標籤', () => lineTagOnce({ ...common, lineEnabled, tagCheck }))
    if (line.status === 'tagged' || line.status === 'closed') {
      try {
        const cleaned = cleanupLines({ git, gh, log, dryRun })
        log(`清理發版線 ${cleaned.status}：${cleaned.text}`)
      } catch (e) { log(`清理發版線出錯，不影響發版：${e.message}`) }
    }
  }
  step('版本 PR', () => autoReleaseOnce({ ...common, tagCheck }))
  const notices = results.map(r => r.notice).filter(Boolean)
  const notice = notices.length ? { notice: notices.join('；') } : {}
  const spoken = results.filter(r => r.status !== 'idle')
  if (!spoken.length) return { status: 'idle', text: results.map(r => r.text).join('；'), ...notice }
  const main = [...spoken].sort((a, b) => PRIORITY.indexOf(a.status) - PRIORITY.indexOf(b.status))[0]
  return { ...main, text: spoken.map(r => r.text).join('；'), ...notice }
}
