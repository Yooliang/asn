// 名字當鍵守門（#2479）和 PR base 比：base 的值每一格（區塊×規則×檔）取「base 的基準」和「base 上那個檔實際命中」較小的一個。
// 實際命中用 base 的入口名單掃，再扣掉 base 的非夥伴名清單與 redefine.json 登記的處數；base 沒有的檔是 0。
// 要重算的檔：和 base 有差異的檔、base 與 head 基準值不同的檔、搬檔清單的來源與新位置。推 main 那一輪照 base 的基準比。
import { execFileSync } from 'node:child_process'
import { gitAt, isMainPush } from './pr-base.mjs'
import { BLOCKS, scanSources, migrationsAt } from './name-key-scan.mjs'
import { applyNotPartner, countBlock, grownRows, notPartnerGrowth } from './name-key-compare.mjs'
import { registeredHits } from './name-key-redefine.mjs'
import { excuseMoves } from './name-key-moves.mjs'

/** 工作樹和 ref 有差異的檔；搬檔時新舊路徑都列 */
export const changedFiles = (repo, ref) =>
  gitAt(repo, ['diff', '--name-only', '--no-renames', '-z', ref, '--']).split('\0').filter(Boolean)

/** 一次讀出 ref 上的多個檔 [{ file, text }]；ref 上沒有的檔不在結果裡 */
export function readAt(repo, ref, files) {
  if (!files.length) return []
  const out = execFileSync('git', ['cat-file', '--batch'],
    { cwd: repo, input: files.map(f => `${ref}:${f}\n`).join(''), stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 29 })
  let at = 0
  return files.flatMap(file => {
    const end = out.indexOf('\n', at)
    const header = out.toString('utf8', at, end)
    at = end + 1
    const found = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header)
    if (!found) {
      if (header.endsWith(' missing')) return []
      throw new Error(`讀不到 ${ref} 上的 ${file}：${header}`)
    }
    const size = Number(found[2])
    const text = out.toString('utf8', at, at + size)
    at += size + 1
    return found[1] === 'blob' ? [{ file, text }] : []
  })
}

const rulesOf = (blocks, block) => blocks[block]?.rules ?? {}
// 基準攤平：「區塊、規則、檔」→ 處數
const cellsOf = blocks => new Map(BLOCKS.flatMap(b => Object.entries(rulesOf(blocks, b))
  .flatMap(([rule, files]) => Object.entries(files).map(([f, n]) => [[b, rule, f].join('\u0000'), n]))))
const fileOfCell = key => key.split('\u0000')[2]

export function filesToCheck({ changed, baseBlocks, headBlocks, moves }) {
  const base = cellsOf(baseBlocks)
  const head = cellsOf(headBlocks)
  const differing = [...new Set([...base.keys(), ...head.keys()])].filter(k => base.get(k) !== head.get(k)).map(fileOfCell)
  return [...new Set([...changed, ...differing, ...moves.flatMap(m => [m.from, m.to])])]
}

const clampRules = (rules, headRules, files, actual) => {
  const clamped = Object.fromEntries(Object.entries(rules).map(([rule, cells]) =>
    [rule, Object.fromEntries(Object.entries(cells).map(([f, n]) => [f, files.has(f) ? Math.min(n, actual[rule]?.[f] ?? 0) : n]))]))
  for (const [rule, cells] of Object.entries(headRules)) for (const [f, n] of Object.entries(cells)) {
    if (rules[rule]?.[f] !== undefined || !files.has(f)) continue
    const existing = Math.min(n, actual[rule]?.[f] ?? 0)
    if (existing > 0) (clamped[rule] ??= {})[f] = existing
  }
  return clamped
}

export function effectiveBase({ repo, ref, base, head, mainPush = isMainPush() }) {
  const worthReading = new Set([...cellsOf(base.blocks).keys(), ...cellsOf(head.blocks).keys()].map(fileOfCell).concat(base.notPartner.map(e => e.file)))
  if (mainPush) return { blocks: base.blocks, notPartner: base.notPartner, files: [] }
  const files = filesToCheck({ changed: changedFiles(repo, ref), baseBlocks: base.blocks, headBlocks: head.blocks, moves: head.moves })
    .filter(f => worthReading.has(f))
  const sources = readAt(repo, ref, files)
  const raw = scanSources(sources, base.entries).hits
  const named = applyNotPartner(raw, base.notPartner)
  const migrations = base.redefine.length ? readAt(repo, ref, [...migrationsAt(repo, ref)]) : []
  const covered = registeredHits(base.redefine, named.rest, { sources, migrations, cutoff: base.entries.migrationCutoff })
  const actual = named.rest.filter(h => !covered.has(h))
  const inSet = new Set(files)
  const blocks = Object.fromEntries(BLOCKS.map(b => [b, { rules: clampRules(rulesOf(base.blocks, b), rulesOf(head.blocks, b), inSet, countBlock(actual, b)) }]))
  const notPartner = base.notPartner.flatMap((e, i) => {
    const count = inSet.has(e.file) ? named.used[i] : e.count
    return count > 0 ? [{ ...e, count }] : []
  })
  return { blocks, notPartner, files }
}

/**
 * head：{ blocks, notPartner, moves, hits: 清單放行後的命中 }
 * 回傳 { grew: 區塊基準比 base 多、搬檔清單也沒放行的列, listed: 非夥伴名清單比 base 多的條目, files: 重算了哪些檔 }
 */
export function growthSinceBase({ repo, ref, base, head, mainPush }) {
  const effective = effectiveBase({ repo, ref, base, head, mainPush })
  const rows = BLOCKS.flatMap(block => grownRows(rulesOf(effective.blocks, block), rulesOf(head.blocks, block), base.entries.pending)
    .map(r => ({ ...r, block })))
  const baseHits = file => scanSources(readAt(repo, ref, [file]), base.entries).hits
  return {
    grew: excuseMoves(rows, head.moves, { baseBlocks: effective.blocks, headBlocks: head.blocks, headHits: head.hits, baseHits }),
    listed: notPartnerGrowth(effective.notPartner, head.notPartner, head.moves),
    files: effective.files,
  }
}
