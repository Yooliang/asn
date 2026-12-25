import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'
import { ALL_JOBS, autoEnabled, notifyStatus } from './notify_status.mjs'

export function statusFromNeeds(needs, { runUrl, guardStep, ciPublish } = {}) {
  const n = needs && typeof needs === 'object' ? needs : {}
  const jobs = ALL_JOBS.filter(j => j in n)
  const results = Object.fromEntries(jobs.map(j => [j, n[j]?.result]))
  return notifyStatus({
    guardResult: n.guard?.result,
    auto: n.guard?.outputs?.auto,
    ciPublish: autoEnabled(ciPublish),
    results,
    jobs,
    version: n.guard?.outputs?.version,
    runUrl,
    guardStep,
    playAlpha: n['android-upload']?.outputs?.alpha_status ? { status: n['android-upload'].outputs.alpha_status, kind: n['android-upload'].outputs.alpha_kind } : undefined,
  })
}

export function main(argv = process.argv.slice(2), env = process.env, {
  writeFile = (p, t) => fs.writeFileSync(p, t),
  appendFile = (p, t) => fs.appendFileSync(p, t),
  log = console.log,
} = {}) {
  const i = argv.indexOf('--out')
  const out = i >= 0 ? argv[i + 1] : undefined
  if (!out) { log('用法：--out <檔案>（環境變數：NEEDS_JSON、RUN_URL、GUARD_STEP、ASN_CI_PUBLISH）'); return 2 }
  let needs
  try { needs = JSON.parse(env.NEEDS_JSON ?? '') } catch { log('NEEDS_JSON 不是有效的 JSON'); return 1 }
  const r = statusFromNeeds(needs, { runUrl: env.RUN_URL, guardStep: env.GUARD_STEP, ciPublish: env.ASN_CI_PUBLISH })
  writeFile(out, `${r.text}\n`)
  if (env.GITHUB_STEP_SUMMARY) appendFile(env.GITHUB_STEP_SUMMARY, `${r.text}\n`)
  log(`通知等級：${r.level}`)
  return 0
}
if (isMainScript(import.meta.url)) process.exit(main())
