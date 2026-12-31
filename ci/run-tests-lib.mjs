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

export const CMD_LIMIT = 24000

export function batchesOf(files, fixedLen, limit = CMD_LIMIT) {
  const out = []
  let cur = []
  let len = fixedLen
  for (const f of files) {
    const add = f.length + 1
    if (cur.length && len + add > limit) {
      out.push(cur)
      cur = []
      len = fixedLen
    }
    cur.push(f)
    len += add
  }
  if (cur.length) out.push(cur)
  return out
}

export function parallelArgs({ env = process.env, platform = process.platform, cores = os.availableParallelism() } = {}) {
  return env.CI && platform === 'linux' ? [`--test-concurrency=${Math.ceil(cores * 1.5)}`] : []
}

const START_WHY = { ENOENT: '找不到要執行的程式', E2BIG: '指令太長', ENAMETOOLONG: '指令太長', EACCES: '沒有權限執行', EMFILE: '開啟的檔案太多', ENOMEM: '記憶體不夠' }

export function startFailText(err) {
  const code = err?.code ?? '未知'
  return `測試程式啟動失敗：${START_WHY[code] ?? '作業系統沒有讓它啟動'}（錯誤代碼 ${code}）`
}

export function runSuite({ rerunOnTimeout = false, say = console.error, ...opts }) {
  const first = runOnce({ ...opts, say })
  if (!rerunOnTimeout || !first.timedOutClean) return first.code
  say('第一次超時、已自動重跑一次（超時前沒有看到測試失敗）')
  return runOnce({ ...opts, say }).code
}

function runOnce({ nodeArgs, files, cwd, env, xvfb, limitMs, say, run = spawnSync, stdio = 'inherit', now = Date.now, cmdLimit = CMD_LIMIT }) {
  const kind = process.stdout.isTTY ? 'spec' : 'tap'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-tap-'))
  const spawn = (args, timeout = limitMs) => (xvfb ? run('xvfb-run', ['-a', process.execPath, ...args], { cwd, stdio, env, timeout }) : run(process.execPath, args, { cwd, stdio, env, timeout }))
  const started = now()
  const end = (code, timedOutClean = false) => ({ code, timedOutClean })
  try {
    const head = [...nodeArgs, `--test-reporter=${kind}`, '--test-reporter-destination=stdout', '--test-reporter=tap']
    const fixed = [process.execPath, 'xvfb-run', '-a', ...head, `--test-reporter-destination=${path.join(dir, 'run-000.tap')}`].reduce((n, x) => n + x.length + 1, 0)
    const batches = batchesOf(files, fixed, cmdLimit)
    const known = new Set(files.map(f => path.resolve(cwd, f)))
    const split = []
    let others = 0
    let red = false
    for (let i = 0; i < batches.length; i++) {
      const left = limitMs - (now() - started)
      if (left <= 0) {
        say(`測試超過 ${limitMs / 60000} 分鐘沒結束，後面還有 ${batches.length - i} 批沒跑到，算失敗`)
        return end(1, !red)
      }
      const tapFile = path.join(dir, `run-${String(i).padStart(3, '0')}.tap`)
      const r = spawn([...head, `--test-reporter-destination=${tapFile}`, ...batches[i]], left)
      if (r.error?.code === 'ETIMEDOUT') {
        say(`測試超過 ${limitMs / 60000} 分鐘沒結束，已收掉（多半是某支測試失敗後沒關假後台）`)
        const seen = splitFiles(fs.existsSync(tapFile) ? fs.readFileSync(tapFile, 'utf8') : '')
        return end(1, !red && !seen.files.length && !seen.others)
      }
      if (r.error) {
        say(startFailText(r.error))
        return end(1)
      }
      if (r.status === 0) continue
      if (typeof r.status !== 'number') return end(1)
      red = true
      const tap = fs.existsSync(tapFile) ? fs.readFileSync(tapFile, 'utf8') : ''
      const got = splitFiles(tap)
      split.push(...got.files)
      others += got.others
    }
    if (!red) return end(0)
    if (!split.length || others || split.some(f => !known.has(path.resolve(cwd, f)))) return end(1)
    let ok = true
    for (const f of split) {
      say(`執行器切包錯誤（Node 測試執行器解析子行程輸出時切壞，不是這個檔的內容），已單獨重跑一次：${f}`)
      const again = spawn([...nodeArgs, `--test-reporter=${kind}`, '--test-reporter-destination=stdout', path.resolve(cwd, f)], RERUN_LIMIT_MS)
      if (again.error) say(startFailText(again.error))
      if (again.status === 0) say(`重跑通過：${f}`)
      else { say(`重跑仍然失敗，算紅：${f}`); ok = false }
    }
    return end(ok ? 0 : 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
