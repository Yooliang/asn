import { COMMIT_PATHS, FILES } from './release-tag.mjs'

const VERSION_LINE = /^\s*"?version"?\s*[:=]\s*"\d+\.\d+\.\d+"\s*,?\s*$/
const STRUCTURE_CHANGE = /^(?:rename (?:from|to)|copy (?:from|to)|new file mode|deleted file mode|old mode|new mode|similarity index|Binary files|GIT binary patch)/m

export function diffProblems(patch, version = '', versions = [version]) {
  const text = String(patch ?? '').replace(/\r/g, '')
  if (!text.trim()) return ['讀不到 PR 的差異內容']
  if (STRUCTURE_CHANGE.test(text)) return ['差異裡有改名、新增、刪除、改權限或二進位檔']
  const problems = []
  const sections = text.split(/^diff --git /m).filter(Boolean)
  const seen = new Set()
  for (const sec of sections) {
    const name = /^a\/(\S+) b\/(\S+)/.exec(sec)
    if (!name || name[1] !== name[2]) { problems.push('差異裡有對不上的檔名'); continue }
    const file = name[2]
    seen.add(file)
    const lines = sec.split('\n')
    const firstHunk = lines.findIndex(l => l.startsWith('@@'))
    const body = (firstHunk < 0 ? [] : lines.slice(firstHunk)).filter(l => /^[+-]/.test(l))
    const added = body.filter(l => l[0] === '+').map(l => l.slice(1))
    const removed = body.filter(l => l[0] === '-').map(l => l.slice(1))
    if (file === FILES.changelog) {
      if (removed.length) problems.push(`${file} 有被刪掉的行`)
      const heading = added.filter(l => /^## /.test(l))
      if (heading.length !== versions.length || !versions.every(v => heading.some(h => h.startsWith(`## ${v}（`)))) problems.push(`${file} 新增的標題不是這一版（${versions.join('、')}）`)
      const odd = added.filter(l => l.trim() && !/^## \d+\.\d+\.\d+（\d{4}-\d{2}-\d{2}）\s*$/.test(l) && !/^- \S/.test(l))
      if (odd.length) problems.push(`${file} 新增了不是標題或條列的行`)
      continue
    }
    if (removed.length !== 1 || added.length !== 1 || !VERSION_LINE.test(removed[0]) || !VERSION_LINE.test(added[0])) problems.push(`${file} 改的不只是版本那一行`)
    else if (!added[0].includes(`"${version}"`)) problems.push(`${file} 新的版本不是這一版（${version}）`)
  }
  for (const f of COMMIT_PATHS) if (!seen.has(f) && f !== FILES.pluginJson) problems.push(`差異裡沒有 ${f}`)
  return problems
}

export const lineContentProblems = (patch, version) => diffProblems(patch, version).filter(p => !p.startsWith(FILES.changelog))
