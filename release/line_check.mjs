import { COMMIT_PATHS } from './release-tag.mjs'

export const WALK_LIMIT = 20
const SHA_RE = /^[0-9a-f]{40}$/

const lines = text => String(text ?? '').split('\n').map(l => l.trim()).filter(Boolean)

export function findLineStart(run, tip) {
  let sha = run(['rev-parse', `${tip}^{commit}`]).trim()
  for (let i = 0; i < WALK_LIMIT; i++) {
    const parents = lines(run(['rev-list', '--parents', '-n', '1', sha]))[0]?.split(' ').slice(1) ?? []
    if (parents.length !== 1) return { start: sha, walked: i }
    const files = lines(run(['diff-tree', '--no-commit-id', '--name-only', '--no-renames', '-r', sha]))
    if (!files.length || files.some(f => !COMMIT_PATHS.includes(f))) return { start: sha, walked: i }
    sha = parents[0]
  }
  return { start: null, walked: WALK_LIMIT }
}

export function lineProblems(run, tip, { mainRef = 'origin/main' } = {}) {
  const problems = []
  let found
  let top
  try {
    top = run(['rev-parse', `${tip}^{commit}`]).trim()
    found = findLineStart(run, top)
  } catch (e) { return { start: null, problems: [`讀不到發版線的歷史（${String(e?.message ?? e).slice(0, 100)}）`] } }
  const start = found.start
  if (!start || !SHA_RE.test(start) || start === top) return { start: null, problems: ['往回找不到發版線的起點（版本提交之前的主線提交）'] }
  try { run(['merge-base', '--is-ancestor', start, mainRef]) } catch { problems.push(`發版線的起點 ${start.slice(0, 8)} 不在 ${mainRef} 上`) }
  return { start, problems }
}
