import { execFileSync } from 'node:child_process'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { PACKS_PER_RELEASE, packCounts } from '../site_console/collector/pack-rule.mjs'
import { ensureCommit, isTestCiOrDoc, recordedState, remoteTags, SIDES } from './deploy_record.mjs'
import { DEFAULT_REPO, parentCheckProblems, TAG_RE } from './tag_check.mjs'

export { PACKS_PER_RELEASE, packCounts }
export const PACKS_NO_WAIT_ABOVE = 8
export const MIN_RELEASE_GAP_MS = 2 * 60 * 60 * 1000
export const CUT_WINDOW = 15
export const STOP_LABEL = '停發版'
export const BACKEND_PATHS = Object.values(SIDES).map(side => side.dir)
const PACK_SUBJECT = /^Merge pull request #(\d+) from [^/\s]+\/pack\//
const BACKEND_OK = new Set(['none', 'deployed'])

const numbers = list => list.map(n => `#${n}`).join('、')
const check = (name, state, text) => ({ name, state, text })

function gapState(count, lastTag, lastTagAt, now) {
  if (count < PACKS_PER_RELEASE) return { state: 'no', note: '' }
  if (count > PACKS_NO_WAIT_ABOVE) return { state: 'ok', note: `；超過 ${PACKS_NO_WAIT_ABOVE} 包，不等間隔` }
  if (!Number.isFinite(lastTagAt) || !Number.isFinite(now)) {
    return { state: 'unknown', noTime: true, note: `；讀不到上一版 ${lastTag} 的標籤時間，停下不發` }
  }
  const minutes = Math.floor((now - lastTagAt) / 60000)
  const enough = now - lastTagAt > MIN_RELEASE_GAP_MS
  return { state: enough ? 'ok' : 'no', note: `；距上一版 ${minutes} 分鐘，${enough ? '已' : '還沒'}超過 ${MIN_RELEASE_GAP_MS / 3600000} 小時` }
}

function packCheck(lastTag, lastTagAt, now, packs) {
  if (!lastTag) return check('合併包', 'unknown', '讀不到遠端上一版的發版標籤')
  const counted = packs.filter(packCounts)
  const ignored = packs.filter(p => !packCounts(p))
  const skipped = ignored.length ? `；只有測試、CI、文件不算的 ${numbers(ignored.map(p => p.number))}` : ''
  const list = counted.length ? `（${numbers(counted.map(p => p.number))}）` : ''
  const gap = gapState(counted.length, lastTag, lastTagAt, now)
  return { ...check('合併包', gap.state,
    `上一版之後算數的有 ${counted.length} 包${list}，門檻 ${PACKS_PER_RELEASE} 包${skipped}${gap.note}`), ...(gap.noTime ? { noTime: true } : {}) }
}

function mainCheck(main) {
  if (!Array.isArray(main?.problems)) return check('主線', 'unknown', '沒有主線檢查結果')
  if (!main.problems.length) return check('主線', 'ok', '最新提交的主線檢查全綠')
  return check('主線', 'no', main.problems.join('；'))
}

function backendCheck(backend) {
  const files = backend?.files ?? []
  const touched = files.length ? ` ${files.length} 個後台檔（${files.slice(0, 3).join('、')}${files.length > 3 ? ' 等' : ''}）` : '後台'
  if (backend?.state === 'none') return check('後台', 'ok', '上一版之後沒有動到資料庫與 relay')
  if (backend?.state === 'deployed') return check('後台', 'ok', `這一版需要的${touched}都已部署`)
  if (backend?.state === 'not-deployed') return check('後台', 'no', `這一版需要的${touched}還沒部署`)
  if (!files.length) return check('後台', 'unknown', '後台的部署紀錄無法確認（沒做完、撤銷過或讀不到）')
  return check('後台', 'unknown', `這一版動到${touched}，程式查不出是否已部署`)
}

function stopCheck(stop) {
  if (stop?.state === 'clear') return check('喊停', 'ok', `沒有開著的單或 PR 掛「${STOP_LABEL}」`)
  if (stop?.state === 'stopped') return check('喊停', 'no', `${numbers(stop.holders)} 掛著「${STOP_LABEL}」`)
  return check('喊停', 'unknown', '查不到有沒有人喊停')
}

export function decideRelease({ lastTag, lastTagAt, now, packs = [], main, backend, stop }) {
  const checks = [packCheck(lastTag, lastTagAt, now, packs), mainCheck(main), backendCheck(backend), stopCheck(stop)]
  const release = checks[0].state === 'ok' && checks[1].state === 'ok' && BACKEND_OK.has(backend?.state) && checks[3].state === 'ok'
  return { release, checks }
}

const STATE_LABEL = { ok: '符合', no: '不符合', unknown: '無法確認' }

export function renderReport({ lastTag, sha }, { release, checks }) {
  return [
    '自動發版檢查（只回報：不改版號、不打標籤、不發版）',
    `上一版：${lastTag ?? '找不到'}　主線：${String(sha ?? '').slice(0, 8)}`,
    `結果：${release ? '這次會發' : '這次不會發'}`,
    ...checks.map(c => `- ［${STATE_LABEL[c.state]}］${c.name}：${c.text}`),
  ].join('\n')
}

const changed = (git, from, to, paths = []) =>
  git(['diff', '--name-only', '--no-renames', '-z', from, to, '--', ...paths]).split('\0').filter(Boolean)

function packsSince(git, from, sha) {
  const out = git(['log', '--first-parent', '--merges', '--format=%H%x09%s', `${from}..${sha}`])
  return out.split('\n').flatMap(line => {
    const [commit, subject = ''] = line.split('\t')
    const hit = PACK_SUBJECT.exec(subject)
    return hit ? [{ number: Number(hit[1]), files: changed(git, `${commit}^1`, commit) }] : []
  })
}

function newestRemoteTag(git) {
  const found = remoteTags(git)
  const tag = [...found.keys()].filter(t => TAG_RE.test(t)).sort((a, b) => compareVersions(a.slice(1), b.slice(1))).at(-1)
  return tag ? { tag, commit: found.get(tag) } : null
}

function lastRelease(git, warn) {
  try {
    const last = newestRemoteTag(git)
    if (!last) return null
    ensureCommit(git, last.commit, last.tag)
    return last
  } catch (e) {
    warn(`讀遠端的發版標籤失敗：${e?.stderr || e?.message || e}`)
    return null
  }
}

export function lastPublished({ git, gh, repo = DEFAULT_REPO, warn = () => {} }) {
  try {
    const found = remoteTags(git)
    const tags = [...found.keys()].filter(t => TAG_RE.test(t)).sort((a, b) => compareVersions(b.slice(1), a.slice(1)))
    for (const tag of tags) {
      let release
      try {
        release = JSON.parse(String(gh(['api', `repos/${repo}/releases/tags/${tag}`])))
      } catch (e) {
        if (/HTTP 404/.test(String(e?.stderr || e?.message || e))) continue
        throw e
      }
      if (release?.draft === false) {
        ensureCommit(git, found.get(tag), tag)
        return { tag, commit: found.get(tag) }
      }
    }
    return null
  } catch (e) {
    warn(`查最近上架的版本失敗：${e?.stderr || e?.message || e}`)
    return null
  }
}

function backendState(git, last, sha, files, warn) {
  if (!last) return 'unknown'
  try {
    return recordedState(git, sha, files)
  } catch (e) {
    warn(`讀後台的部署紀錄失敗：${e?.stderr || e?.message || e}`)
    return 'unknown'
  }
}

function mainState(sha, gh, repo, strict = false) {
  const problems = parentCheckProblems({ tag: 'main', git: { parentOfTag: () => sha }, gh, repo, strict })
  return { sha, problems: problems.map(p => p.split('，已擋下')[0].replace('在標籤提交的上一個提交上', '在這個提交上')) }
}

function stopState(gh, repo, warn) {
  try {
    const rows = JSON.parse(gh(['api', '-X', 'GET', `repos/${repo}/issues`, '-f', `labels=${STOP_LABEL}`, '-f', 'state=open']))
    if (!Array.isArray(rows)) throw new Error('回應不是清單')
    return rows.length ? { state: 'stopped', holders: rows.map(r => r.number) } : { state: 'clear', holders: [] }
  } catch (e) {
    warn(`查「${STOP_LABEL}」標籤失敗：${e?.message ?? e}`)
    return { state: 'unknown', holders: [] }
  }
}

function tagTime(git, last, warn) {
  if (!last) return undefined
  try {
    const seconds = Number(git(['show', '-s', '--format=%ct', `${last.commit}^{commit}`]).trim())
    if (Number.isInteger(seconds) && seconds > 0) return seconds * 1000
    warn(`讀上一版 ${last.tag} 的標籤時間失敗：git 沒有回傳時間`)
  } catch (e) {
    warn(`讀上一版 ${last.tag} 的標籤時間失敗：${e?.stderr || e?.message || e}`)
  }
  return undefined
}

function factsAt({ git, gh, repo, warn, last, sha, stop, now, strict = false }) {
  const files = last ? changed(git, last.commit, sha, BACKEND_PATHS).filter(f => !isTestCiOrDoc(f)) : []
  return {
    sha,
    lastTag: last?.tag ?? null,
    lastTagAt: tagTime(git, last, warn),
    now,
    packs: last ? packsSince(git, last.commit, sha) : [],
    main: mainState(sha, gh, repo, strict),
    backend: { state: backendState(git, last, sha, files, warn), files },
    stop,
  }
}

export function collectFacts({ git, gh, repo = DEFAULT_REPO, warn = () => {}, now = Date.now() }) {
  git(['fetch', '--quiet', '--no-tags', 'origin', 'main'])
  const sha = git(['rev-parse', 'origin/main']).trim()
  const last = lastRelease(git, warn)
  return factsAt({ git, gh, repo, warn, last, sha, now, stop: stopState(gh, repo, warn) })
}

export function pickCutCommit({ git, gh, repo = DEFAULT_REPO, warn = () => {}, limit = CUT_WINDOW, published = false, strict = false, now = Date.now() }) {
  git(['fetch', '--quiet', '--no-tags', 'origin', 'main'])
  const last = published ? lastPublished({ git, gh, repo, warn }) : lastRelease(git, warn)
  const stop = stopState(gh, repo, warn)
  const candidates = git(['rev-list', '--first-parent', '-n', String(limit), 'origin/main']).split('\n').map(s => s.trim()).filter(Boolean)
  const tried = []
  for (const sha of candidates) {
    const facts = factsAt({ git, gh, repo, warn, last, sha, stop, now, strict })
    const decision = decideRelease(facts)
    tried.push({ sha, decision })
    if (decision.release) return { pick: facts, tried }
    if (decision.checks[0].state !== 'ok' || decision.checks[3].state !== 'ok') break
  }
  return { pick: null, tried }
}

const run = (cmd, args) => execFileSync(cmd, args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] })

export function main({
  git = args => run('git', ['-c', 'core.quotepath=off', ...args]),
  gh = args => run('gh', args),
  log = console.log,
  warn = console.error,
} = {}) {
  let facts
  try {
    facts = collectFacts({ git, gh, warn })
  } catch (e) {
    log('自動發版檢查沒做成，當作這次不會發')
    warn(String(e?.stderr || e?.message || e).trim())
    return 2
  }
  log(renderReport(facts, decideRelease(facts)))
  return 0
}

if (isMainScript(import.meta.url)) process.exitCode = main()
