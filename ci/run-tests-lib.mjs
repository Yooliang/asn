import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const RERUN_LIMIT_MS = 5 * 60 * 1000

export const SPLIT_ERROR = 'Unable to deserialize cloned data due to invalid or unsupported version'

export function failuresOf(tap) {
  const lines = String(tap).split(/\r?\n/)
  const out = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)not ok \d+ - (.*)$/.exec(lines[i])
    if (!m) continue
    let j = i + 1
    while (j < lines.length && !/^\s*(not ok|ok) \d+ - /.test(lines[j]) && !/^#/.test(lines[j])) j++
    let k = i - 1
    while (k >= 0 && /^\s*#/.test(lines[k])) k--
    const directive = /\s#\s*(SKIP|TODO)\b/i.test(m[2])
    out.push({ top: m[1] === '', name: m[2], directive, split: lines.slice(k + 1, j).some(l => l.includes(SPLIT_ERROR)) })
  }
  return out
}

export function splitFiles(tap) {
  const fails = failuresOf(tap).filter(f => !f.directive)
  const files = fails.filter(f => f.top && f.split).map(f => f.name)
  const others = fails.filter(f => !(f.top && f.split))
  return { files, others: others.length }
}

export function runSuite({ nodeArgs, files, cwd, env, xvfb, limitMs, say = console.error, run = spawnSync, stdio = 'inherit' }) {
  const kind = process.stdout.isTTY ? 'spec' : 'tap'
  const tapFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'asn-tap-')), 'run.tap')
  const spawn = (args, timeout = limitMs) => (xvfb ? run('xvfb-run', ['-a', process.execPath, ...args], { cwd, stdio, env, timeout }) : run(process.execPath, args, { cwd, stdio, env, timeout }))
  const r = spawn([...nodeArgs, `--test-reporter=${kind}`, '--test-reporter-destination=stdout', '--test-reporter=tap', `--test-reporter-destination=${tapFile}`, ...files])
  if (r.error?.code === 'ETIMEDOUT') say(`測試超過 ${limitMs / 60000} 分鐘沒結束，已收掉（多半是某支測試失敗後沒關假後台）`)
  if (r.status === 0) return 0
  if (r.error || typeof r.status !== 'number') return 1
  const tap = fs.existsSync(tapFile) ? fs.readFileSync(tapFile, 'utf8') : ''
  const { files: split, others } = splitFiles(tap)
  if (!split.length || others) return 1
  let ok = true
  for (const f of split) {
    say(`執行器切包錯誤（Node 測試執行器解析子行程輸出時切壞，不是這個檔的內容），已單獨重跑一次：${f}`)
    const again = spawn([...nodeArgs, `--test-reporter=${kind}`, '--test-reporter-destination=stdout', path.resolve(cwd, f)], RERUN_LIMIT_MS)
    if (again.status === 0) say(`重跑通過：${f}`)
    else { say(`重跑仍然失敗，算紅：${f}`); ok = false }
  }
  return ok ? 0 : 1
}
