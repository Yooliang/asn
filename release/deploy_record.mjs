import { isDocOrCi, isTestPath } from '../ci/pr-checklist.mjs'

export const SIDES = {
  db: { key: 'db', label: '資料庫', prefix: 'backend-db', dir: 'supabase/migrations' },
  fn: { key: 'fn', label: 'relay 函式', prefix: 'backend-fn', dir: 'supabase/functions' },
}

export const isTestCiOrDoc = file => isTestPath(file) || isDocOrCi(file) || file.startsWith('ci/')

export const tagName = (side, time, mark) => `${side.prefix}/${time}/${mark}`

const stampOf = ms => new Date(ms).toISOString().replace(/[-:.]/g, '')

function msOf(stamp) {
  const [, y, mo, d, h, mi, s, ms] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z$/.exec(stamp)
  return Date.UTC(y, mo - 1, d, h, mi, s, ms)
}

export function nextStamp(groups, now) {
  const last = groups.at(-1)
  return stampOf(last ? Math.max(now.getTime(), msOf(last.time) + 1) : now.getTime())
}

export function remoteTags(git) {
  const found = new Map()
  for (const line of git(['ls-remote', '--tags', 'origin']).split('\n')) {
    const [commit, ref = ''] = line.trim().split('\t')
    const name = ref.replace(/^refs\/tags\//, '')
    const tag = name.replace(/\^\{\}$/, '')
    if (tag && (name.endsWith('^{}') || !found.has(tag))) found.set(tag, commit)
  }
  return found
}

export function ensureCommit(git, commit, tag) {
  try {
    git(['cat-file', '-e', `${commit}^{commit}`])
  } catch {
    git(['fetch', '--quiet', '--no-tags', 'origin', `refs/tags/${tag}`])
    git(['cat-file', '-e', `${commit}^{commit}`])
  }
}

export function recordGroups(tags, side) {
  const shape = new RegExp(`^${side.prefix}/(\\d{8}T\\d{9}Z)/(start|done)$`)
  const groups = new Map()
  for (const [tag, commit] of tags) {
    const hit = shape.exec(tag)
    if (!hit) continue
    const [, time, mark] = hit
    groups.set(time, { ...groups.get(time), time, [mark]: commit })
  }
  return [...groups.values()].sort((a, b) => a.time.localeCompare(b.time))
}

export const lastDone = groups => groups.findLast(g => g.done) ?? null

export function writeMark(git, side, time, mark, commit) {
  git(['push', '--quiet', 'origin', `${commit}:refs/tags/${tagName(side, time, mark)}`])
}

export function sideChanges(git, side, from, to) {
  const parts = git(['diff', '--name-status', '--no-renames', '-z', from, to, '--', side.dir]).split('\0')
  const changes = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (!isTestCiOrDoc(parts[i + 1])) changes.push({ status: parts[i], file: parts[i + 1] })
  }
  return changes
}

function sideState(git, tags, side, sha, touched) {
  const latest = recordGroups(tags, side).at(-1)
  if (!latest) return touched ? 'unknown' : 'none'
  if (!latest.done) return 'unknown'
  ensureCommit(git, latest.done, tagName(side, latest.time, 'done'))
  return git(['diff', '--name-only', '--no-renames', '-z', `${latest.done}...${sha}`, '--', side.dir])
    .split('\0').some(f => f && !isTestCiOrDoc(f)) ? 'not-deployed' : 'deployed'
}

export function recordedState(git, sha, files) {
  const tags = remoteTags(git)
  const states = Object.values(SIDES)
    .map(side => sideState(git, tags, side, sha, files.some(f => f.startsWith(`${side.dir}/`))))
  return ['unknown', 'not-deployed'].find(s => states.includes(s)) ?? (files.length ? 'deployed' : 'none')
}
