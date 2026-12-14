import { execFileSync, execSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isMainScript } from '../build/lib/root.mjs'
import { ensureCommit, lastDone, nextStamp, recordGroups, remoteTags, SIDES, sideChanges, tagName, writeMark } from './deploy_record.mjs'

export const PROJECT_REF = 'etccgmkrosbzpltudlgt'
export const PGLITE_VERSION = '0.5.13'
export const PROBE_URL = `https://${PROJECT_REF}.supabase.co/functions/v1/relay?action=whoami`
export const FUNCTION_DEPLOY = `npx -y supabase@2 functions deploy relay --project-ref ${PROJECT_REF} --no-verify-jwt --use-api`
export const migrationCommand = file => `npx -y supabase@2 db query --linked -f ${file}`
export const SCHEMA_CHECK = 'node supabase/tools/schema-check.mjs'

const SQL_FILE = /^supabase\/(migrations|rollback)\/[\w.-]+\.sql$/
const USAGE = [
  '用法（在要部署的那個工作目錄裡跑）：',
  '  node release/backend_deploy.mjs db <migration 檔…>',
  '  node release/backend_deploy.mjs db --record-only [已經套過的 migration 檔…]',
  '  node release/backend_deploy.mjs fn [--record-only]',
  '  node release/backend_deploy.mjs revoke db|fn',
  '  回退：db --rollback <舊提交> <回復檔…>、fn --rollback <舊提交>',
  '  接手沒做完的那一次：加 --take-over',
].join('\n')

class Refused extends Error {}
const refuse = text => { throw new Refused(text) }

function parseArgs(argv) {
  const opts = { recordOnly: false, takeOver: false, rollback: null, rest: [] }
  const [command, ...args] = argv
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--record-only') opts.recordOnly = true
    else if (args[i] === '--take-over') opts.takeOver = true
    else if (args[i] === '--rollback') opts.rollback = args[++i] ?? refuse(USAGE)
    else if (args[i].startsWith('--')) refuse(`不認得的參數 ${args[i]}\n${USAGE}`)
    else opts.rest.push(args[i].replaceAll('\\', '/'))
  }
  if (command === 'revoke') {
    if (!SIDES[opts.rest[0]] || opts.rest.length !== 1 || opts.recordOnly || opts.takeOver || opts.rollback) refuse(USAGE)
    return { command, side: SIDES[opts.rest[0]], ...opts }
  }
  if (!SIDES[command]) refuse(USAGE)
  if (opts.recordOnly && opts.rollback) refuse('--record-only 和 --rollback 不能一起用')
  if (command === 'fn' && opts.rest.length) refuse(USAGE)
  return { command, side: SIDES[command], ...opts }
}

function isAncestor(git, from, to) {
  try {
    git(['merge-base', '--is-ancestor', from, to])
    return true
  } catch (e) {
    if (e.status === 1) return false
    throw e
  }
}

function readRecord(git, side) {
  const groups = recordGroups(remoteTags(git), side)
  const done = lastDone(groups)
  if (done) ensureCommit(git, done.done, tagName(side, done.time, 'done'))
  return { groups, latest: groups.at(-1) ?? null, done: done?.done ?? null }
}

function targetCommit(git, opts) {
  const head = git(['rev-parse', 'HEAD']).trim()
  if (!opts.rollback) return head
  const target = git(['rev-parse', '--verify', `${opts.rollback}^{commit}`]).trim()
  if (opts.command === 'fn' && target !== head) refuse(`回退函式要在舊提交的工作目錄裡跑：現在是 ${head.slice(0, 8)}，要回到 ${target.slice(0, 8)}`)
  return target
}

function checkRecord(git, opts, record, target) {
  const { side } = opts
  if (record.latest && !record.latest.done && !opts.takeOver) {
    refuse(`${side.label}最新一筆紀錄（${record.latest.time}）只有開始、沒有完成：有人正在部署，或上一次失敗了。確認過之後加 --take-over 接手`)
  }
  if (opts.rollback) {
    if (!record.done) refuse(`${side.label}還沒有完成的紀錄，沒有東西可以回退`)
    if (target === record.done || !isAncestor(git, target, record.done)) refuse(`回退目標 ${target.slice(0, 8)} 不是上一次部署 ${record.done.slice(0, 8)} 之前的提交`)
    return
  }
  if (!record.done) {
    if (!opts.recordOnly) refuse(`${side.label}還沒有任何完成的紀錄：先用 --record-only 建第一筆基準`)
    return
  }
  if (opts.command === 'fn' && opts.recordOnly) refuse('relay 函式已經有紀錄，--record-only 只用來建第一筆基準')
  if (!isAncestor(git, record.done, target)) refuse(`要部署的 ${target.slice(0, 8)} 不是上一次部署 ${record.done.slice(0, 8)} 的後代；要回到舊版請用 --rollback`)
}

function rollbackFiles(git, files) {
  if (!files.length) refuse('回退資料庫要列出這次要跑的回復檔（supabase/rollback/ 底下）')
  for (const file of files) {
    if (!SQL_FILE.test(file) || !file.startsWith('supabase/rollback/')) refuse(`${file} 不是 supabase/rollback/ 底下的回復檔`)
    git(['cat-file', '-e', `HEAD:${file}`])
  }
  return files
}

function migrationFiles(git, opts, done, target) {
  if (opts.rollback) return rollbackFiles(git, opts.rest)
  if (!done) {
    if (opts.rest.length) refuse('建第一筆基準不用列檔案')
    return []
  }
  const changes = sideChanges(git, SIDES.db, done, target)
  const rewritten = changes.filter(c => c.status !== 'A').map(c => c.file)
  if (rewritten.length && !opts.recordOnly) refuse(`上一次部署之後有舊的 migration 被改或刪掉：${rewritten.join('、')}。查清楚正式庫的狀態後用 --record-only`)
  const added = changes.filter(c => c.status === 'A').map(c => c.file).sort()
  const given = [...new Set(opts.rest)].sort()
  const missing = added.filter(f => !given.includes(f))
  const extra = given.filter(f => !added.includes(f))
  if (missing.length || extra.length) {
    refuse(['列出的 migration 和這次新增的對不上', ...missing.map(f => `少了 ${f}`), ...extra.map(f => `多了 ${f}`)].join('\n'))
  }
  if (!added.length && !opts.recordOnly) refuse('上一次部署之後沒有新增的 migration，沒有東西要套')
  const unsafe = added.filter(f => !SQL_FILE.test(f))
  if (unsafe.length) refuse(`檔名有不能放進指令的字：${unsafe.join('、')}`)
  return added
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

function checkTools(root, needSchemaCheck) {
  const linked = readText(path.join(root, 'supabase', '.temp', 'project-ref'))?.trim()
  if (linked !== PROJECT_REF) refuse(`這個工作目錄沒有連到專案 ${PROJECT_REF}：先跑 npx -y supabase@2 link --project-ref ${PROJECT_REF}`)
  if (!needSchemaCheck) return
  const pkg = readText(path.join(root, 'node_modules', '@electric-sql', 'pglite', 'package.json'))
  const version = pkg ? JSON.parse(pkg).version : null
  if (version !== PGLITE_VERSION) {
    refuse(`對帳需要 pglite ${PGLITE_VERSION}（現在：${version ?? '沒裝'}）：在倉庫根目錄跑 npm i --no-save --no-package-lock @electric-sql/pglite@${PGLITE_VERSION} supabase@2`)
  }
}

function startRecord(git, side, record, commit, now) {
  const time = nextStamp(record.groups, now())
  writeMark(git, side, time, 'start', commit)
  const seen = new Set([time, ...record.groups.map(g => g.time)])
  if (recordGroups(remoteTags(git), side).some(g => !seen.has(g.time))) refuse(`剛剛有別人也開始部署${side.label}，這一次停在這裡；兩邊確認清楚後加 --take-over 重跑`)
  return time
}

async function deploy(opts, { git, root, run, probe, now, log }) {
  git(['fetch', '--quiet', '--no-tags', 'origin', 'main'])
  if (git(['status', '--porcelain', '--untracked-files=all', '--', 'supabase']).trim()) refuse('supabase/ 有還沒提交的改動，先提交或還原再部署')
  const target = targetCommit(git, opts)
  if (!isAncestor(git, target, 'origin/main')) refuse(`${target.slice(0, 8)} 不在 origin/main 上，只部署已經合進主線的提交`)
  const { side } = opts
  const record = readRecord(git, side)
  checkRecord(git, opts, record, target)
  const files = opts.command === 'db' ? migrationFiles(git, opts, record.done, target) : []
  const needSchemaCheck = opts.command === 'fn' || opts.recordOnly
  checkTools(root, needSchemaCheck)
  if (needSchemaCheck) run(SCHEMA_CHECK)
  const time = startRecord(git, side, record, target, now)
  if (!opts.recordOnly) {
    if (opts.command === 'db') for (const file of files) run(migrationCommand(file))
    else {
      run(FUNCTION_DEPLOY)
      const status = await probe(PROBE_URL)
      if (status !== 401) refuse(`部署後不帶金鑰呼叫 relay 應該回 401，實際回 ${status}；沒有記成完成`)
    }
  }
  writeMark(git, side, time, 'done', target)
  log(`已記錄：${side.label}部署到 ${target}（${tagName(side, time, 'done')}）`)
  if (opts.rollback && opts.command === 'db') {
    revoke(side, { git, now, log })
  }
}

function revoke(side, { git, now, log }) {
  const record = readRecord(git, side)
  const commit = record.done ?? git(['rev-parse', 'HEAD']).trim()
  const time = nextStamp(record.groups, now())
  writeMark(git, side, time, 'start', commit)
  log(`已撤銷：${side.label}現在是「無法確認」（${tagName(side, time, 'start')}）；下次部署要加 --take-over`)
}

const gitAt = cwd => args => execFileSync('git', ['-c', 'core.quotepath=off', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] })

export async function main({
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  run,
  probe = async url => (await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000) })).status,
  now = () => new Date(),
  log = console.log,
  warn = console.error,
} = {}) {
  try {
    const opts = parseArgs(argv)
    const root = gitAt(cwd)(['rev-parse', '--show-toplevel']).trim()
    const git = gitAt(root)
    const runHere = run ?? (command => execSync(command, { cwd: root, stdio: 'inherit' }))
    if (opts.command === 'revoke') revoke(opts.side, { git, now, log })
    else await deploy(opts, { git, root, run: runHere, probe, now, log })
    return 0
  } catch (e) {
    if (e instanceof Refused) {
      warn(e.message)
      return 1
    }
    warn(`部署沒有完成，沒有記成完成：${String(e?.stderr || e?.message || e).trim()}`)
    return 2
  }
}

if (isMainScript(import.meta.url)) process.exitCode = await main()
