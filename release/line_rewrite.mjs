import { DEFAULT_REPO } from './tag_check.mjs'
import { lineMilestone } from './version_line.mjs'

export const REWRITE_SECTIONS = ['標題帶內部用語、沒進更新說明的單號', '合併包有列、但找不到合併紀錄的單號']

export function rewriteRows(body) {
  const lines = String(body ?? '').split(/\r?\n/).map(l => l.trimEnd())
  const rows = []
  for (const h of REWRITE_SECTIONS) {
    const at = lines.indexOf(`### ${h}`)
    if (at < 0) continue
    for (const l of lines.slice(at + 1)) {
      if (/^#{1,6} /.test(l)) break
      if (l.trim()) rows.push(l.trim())
    }
  }
  return rows
}

export const rewriteTitle = version => `重寫 ${version} 更新說明`

const failed = (step, r) => `${step}失敗：${String(r.stderr || r.stdout || '').trim().slice(0, 200)}`

export function rewriteIssue({ gh, version, number, body, dryRun = false }) {
  const rows = rewriteRows(body)
  if (!rows.length) return ''
  const title = rewriteTitle(version)
  if (dryRun) return `；（只報告）會開單「${title}」`
  const found = gh(['issue', 'list', '--repo', DEFAULT_REPO, '--state', 'all', '--search', `"${title}" in:title`, '--json', 'number,title'])
  let titles = null
  if (found.status === 0) { try { titles = JSON.parse(found.stdout || '[]').map(x => x.title) } catch { titles = null } }
  if (!Array.isArray(titles)) return `；查「${title}」有沒有單失敗，沒開單`
  if (titles.includes(title)) return `；「${title}」已有單，沒重開`
  const text = [`發版線 PR #${number} 打標籤時沒擋，但這些條目要有人重寫成使用者看得懂的話（接 #4521、#5098）：`, '', ...rows.map(r => (r.startsWith('- ') ? r : `- ${r}`)), '', '改好的條目貼在這張單上，由有官網寫入金鑰的人寫進官網版本紀錄。'].join('\n')
  const made = gh(['issue', 'create', '--repo', DEFAULT_REPO, '--milestone', lineMilestone(version),'--title', title, '--body', text])
  return made.status === 0 ? `；已開單「${title}」` : `；${failed('開重寫更新說明的單', made)}`
}
