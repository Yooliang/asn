import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eachFlag } from './cli-flags.mjs'
import { renameTree, scanTree } from './scan-files.mjs'
import { runPrep, stageSource } from './stage-source.mjs'

export const buildSite = async ({ repo, out, ref = '', prep = true, tmpName, loadRules, write, offsite = true }) => {
  fs.rmSync(out, { recursive: true, force: true })
  const rules = await loadRules()
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), tmpName))
  try {
    if (prep) runPrep(repo)
    stageSource({ repo, ref, into: staging })
    const built = path.join(staging, 'dist')
    const result = await write({ staging, built })
    renameTree(built, rules.renames, { offsite })
    const hits = scanTree(built, rules.forbidden)
    if (hits.length) throw new Error(`輸出裡還有不該出現的字，沒有產出 dist（共 ${hits.length} 處）：\n${hits.slice(0, 40).join('\n')}`)
    fs.cpSync(built, out, { recursive: true })
    return result
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

export const readWithRef = (argv, usage) => {
  const refs = []
  eachFlag(argv, (flag, value, raw) => {
    const ref = flag === '--with' ? value() : ''
    if (!ref) throw new Error(`看不懂的參數：${raw}（用法：${usage}）`)
    refs.push(ref)
  })
  if (refs.length > 1) throw new Error('--with 一次只收一支分支')
  return refs[0] ?? ''
}
