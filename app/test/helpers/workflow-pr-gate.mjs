import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { stepsOf } from './workflow-model.mjs'

const root = new URL('../../../', import.meta.url)

export const BASH = (process.platform === 'win32' ? ['C:/Program Files/Git/bin/bash.exe', 'C:/Program Files (x86)/Git/bin/bash.exe'] : ['/bin/bash', '/usr/bin/bash']).find(p => fs.existsSync(p))
export const JQ = ['/usr/bin/jq', '/usr/local/bin/jq', '/opt/homebrew/bin/jq', 'C:/Program Files/Git/usr/bin/jq.exe'].find(p => fs.existsSync(p))
export const posix = p => p.split(path.sep).join('/')

export const scopeStepRun = job => stepsOf(job).find(st => st.id === 's').run
export const scopeReads = job => stepsOf(job).find(st => /^actions\/checkout@/.test(st.uses ?? ''))['with']['sparse-checkout'].trim().split('\n').map(l => l.trim())

export const runScopeStep = (job, event, files, fail = false, checkedOut = true, nodeOutput = null, env = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-'))
  const out = path.join(dir, 'out')
  const fake = 'gh() { if [ -n "${FAKE_FAIL:-}" ]; then return 1; fi; printf \'%s\' "${FAKE_FILES:-}"; }\n'
  try {
    const reads = checkedOut ? scopeReads(job) : []
    for (const d of reads) {
      fs.mkdirSync(path.dirname(path.join(dir, d)), { recursive: true })
      fs.symlinkSync(new URL(d, root), path.join(dir, d), 'junction')
    }
    let pathEnv = process.env.PATH
    if (nodeOutput !== null) {
      const bin = path.join(dir, 'bin')
      fs.mkdirSync(bin)
      fs.writeFileSync(path.join(bin, 'node'), '#!/bin/sh\nprintf \'%s\' "${FAKE_NODE:-}"\n', { mode: 0o755 })
      pathEnv = `${posix(bin)}${path.delimiter}${pathEnv}`
    }
    const r = spawnSync(BASH, ['-c', fake + scopeStepRun(job)], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: pathEnv, EVENT: event, PR: '1', MERGE_SHA: 'c'.repeat(40), GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 'x', HEAD_REF: 'oyster/x', GITHUB_OUTPUT: posix(out), GITHUB_STEP_SUMMARY: posix(path.join(dir, 'sum')), FAKE_FILES: files.join('\n'), FAKE_FAIL: fail ? '1' : '', FAKE_NODE: nodeOutput ?? '', ...env } })
    if (r.status !== 0) throw new Error(`scope 結束碼 ${r.status}：${r.stderr}`)
    const got = Object.fromEntries(fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => l.split('=')))
    return { got, extra: fs.readdirSync(dir).filter(f => f !== 'out' && f !== 'sum' && f !== 'bin' && !reads.some(d => d.split('/')[0] === f)), log: r.stdout }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export const runGateStep = (job, needs, extra = {}) => {
  const fixed = Object.fromEntries(Object.entries(stepsOf(job)[0].env ?? {}).filter(([, v]) => !String(v).includes('${{')))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'))
  try {
    const r = spawnSync(BASH, ['-e', '-c', stepsOf(job)[0].run], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${path.dirname(JQ)}${path.delimiter}${process.env.PATH}`, ...fixed, ...extra, NEEDS: needs, GITHUB_STEP_SUMMARY: posix(path.join(dir, 'sum')) } })
    return { code: r.status, text: r.stdout }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export const runEnvGateStep = (job, env) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-'))
  try {
    const r = spawnSync(BASH, ['-e', '-c', stepsOf(job)[0].run], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env, GITHUB_STEP_SUMMARY: posix(path.join(dir, 'sum')) } })
    return { code: r.status, text: r.stdout }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export const needsJson = results => JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { result: v, outputs: {} }])))
