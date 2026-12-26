import fs from 'node:fs'
import path from 'node:path'
import { PACK_VAR } from './pack-runs-on.mjs'
import { shellCommands } from './shell-commands.mjs'
import { asList, jobsOf, loadWorkflow, stepsOf } from './workflow-model.mjs'

export const HEAD = ['種類', '名稱', '套件', '誰裝', '最低版本', '用在哪', '說明']
export const KINDS = ['帳號', '免密碼', '指令', '路徑', '套件清單', '字型']
export const CHECKED_KINDS = ['帳號', '免密碼', '指令', '路徑']
export const MUST = '機器必備'
export const NICE = '機器建議'
export const SELF = '工作自己裝'
export const STEP = '開跑前檢查機器工具'
export const CHECKER = 'ci/check-runner-tools.sh'

const BUILTINS = new Set('. : [ alias bg break builtin caller cd command compgen continue declare echo eval exec exit export false fg getopts hash help jobs kill let local mapfile popd printf pushd pwd read readarray readonly return set shift shopt source test times trap true type typeset ulimit umask unalias unset wait'.split(' '))

export const parseTools = text => text.replace(/\r\n/g, '\n').split('\n').filter(Boolean).slice(1).map((line, i) => {
  const cells = line.split('\t')
  const [kind, tool, pkg, by, min, where, why] = cells
  return { line: i + 2, cells, kind, tool, pkg, by, min, jobs: (where ?? '').split(','), why }
})

export const commandsOf = row => (row.kind === '指令' || row.kind === '免密碼' ? row.tool.split(' ').flatMap(n => n.split('|')) : [])

export function movableJobs(workflows) {
  const out = []
  for (const [file, raw] of Object.entries(workflows)) {
    for (const [name, job] of Object.entries(jobsOf(raw))) if (String(job['runs-on']).includes(`vars.${PACK_VAR}`)) out.push({ id: `${file}:${name}`, job })
  }
  return out
}

export function commandsUsedBy(job, readRepo) {
  const used = new Set()
  const seen = new Set()
  const take = text => {
    for (const c of shellCommands(text).used) if (!BUILTINS.has(c)) used.add(c)
    for (const [, script] of text.matchAll(/(?:^|[\s"'/])(ci\/[\w-]+\.sh)\b/g)) if (!seen.has(script)) { seen.add(script); take(readRepo(script)) }
  }
  for (const step of stepsOf(job)) {
    if (typeof step.run === 'string') take(step.run)
    if (typeof step.uses === 'string' && step.uses.startsWith('./.github/actions/')) {
      const { wf } = loadWorkflow(readRepo(path.posix.join(step.uses, 'action.yml')))
      for (const s of asList(wf.doc.runs?.steps)) if (typeof s?.run === 'string') take(s.run)
    }
  }
  return [...used].sort()
}

export const unregistered = (id, commands, rows) => commands.filter(c => !rows.some(r => r.by !== NICE && commandsOf(r).includes(c) && (r.jobs.includes('*') || r.jobs.includes(id))))

const NOT_AFTER_RELEASE = `\${{ ${['github', 'event_name'].join('.')} != 'workflow_run' }}`
const isCheckout = step => /^actions\/checkout@/.test(step.uses ?? '')

export function preflightProblem(job) {
  const steps = stepsOf(job)
  const at = steps.findIndex(isCheckout)
  if (at < 0) return '沒有取程式碼'
  if (steps[at].if !== undefined) return '取程式碼那一步有條件'
  const next = steps[at + 1]
  const { name: title, run } = next ?? {}
  if (title !== STEP || typeof run !== 'string') return `取程式碼的下一步不是「${STEP}」`
  if (next['continue-on-error'] !== undefined) return '那一步不准寫 continue-on-error'
  if (next.if !== undefined && next.if !== NOT_AFTER_RELEASE) return `那一步不准有這個條件：${next.if}`
  const dir = typeof steps[at].with?.path === 'string' ? `${steps[at].with.path}/` : ''
  if (!new RegExp(`^bash "\\$GITHUB_WORKSPACE/${dir}${CHECKER.replace('.', '\\.')}"(?: --all)?$`).test(run.trim())) return `那一步沒有跑 ${CHECKER}：${run}`
  return ''
}

const SPAWN = /\b(?:spawn|spawnSync|execFile|execFileSync)\(\s*(['"`])([A-Za-z][\w.-]*)\1/g

export function literalSpawns(root, dirs) {
  const out = new Map()
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (!['node_modules', 'target', 'vendor', 'dist'].includes(e.name)) walk(p) } else if (/\.m?js$/.test(e.name)) {
        for (const m of fs.readFileSync(p, 'utf8').matchAll(SPAWN)) out.set(m[2], [...(out.get(m[2]) ?? []), path.relative(root, p).replaceAll('\\', '/')])
      }
    }
  }
  for (const d of dirs) walk(path.join(root, d))
  return out
}
