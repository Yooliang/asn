import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { repoRoot } from '../../../build/lib/root.mjs'
import { findBlocks, dropComments } from './extract.mjs'

const ref = process.argv[2] ?? 'origin/main'
const DOC = 'site_official/public/skill/asn-cloud-agent.md'
const old = execFileSync('git', ['show', `${ref}:${DOC}`], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 1 << 26 })
const now = fs.readFileSync(path.join(repoRoot, DOC), 'utf8')

const before = findBlocks(old)
const after = (() => {
  const lines = now.replace(/\r\n/g, '\n').split('\n')
  const blocks = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^```(js|bash|python)$/.exec(lines[i])
    if (!m) continue
    let j = i + 1
    while (lines[j] !== '```') j++
    blocks.push({ lang: m[1], open: i, close: j, body: lines.slice(i + 1, j).join('\n') })
    i = j
  }
  return { lines, blocks }
})()

let bad = 0
const fail = msg => { bad++; console.log('不一致：' + msg) }
const big = after.blocks.filter(b => b.body.split('\n').length > 15 || b.lang === 'python')
if (big.length !== before.found.length) fail(`區塊數 ${big.length} ≠ ${before.found.length}`)
before.found.forEach((b, i) => {
  const want = dropComments(b.body, b.part.kind).text
  if (big[i]?.body !== want) fail(`${b.part.file} 去掉註釋後和產物區塊不同`)
  else console.log(`相同 ${b.part.file}（${want.split('\n').length} 行）`)
})

const strip = (lines, blocks) => {
  const out = []
  let c = 0
  for (const b of blocks) { out.push(...lines.slice(c, b.open + 1)); c = b.close }
  out.push(...lines.slice(c))
  return out
}
const dropNotes = lines => {
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] === '這支程式原有的說明（程式本身不放註釋，改寫在這裡）：') {
      i += 2
      while (lines[i] !== '') i++
      continue
    }
    out.push(lines[i])
  }
  return out
}
const oldProse = strip(before.lines, before.found.map(b => ({ open: b.open, close: b.close })))
const newProse = dropNotes(strip(after.lines, big))
const same = oldProse.length === newProse.length && oldProse.every((l, i) => l === newProse[i])
if (!same) fail('文字部分（程式碼區塊以外）和抽出前不同')
else console.log(`文字部分逐行相同（${oldProse.length} 行）`)
console.log(bad ? `共 ${bad} 處不一致` : '全部一致')
process.exit(bad ? 1 : 0)
