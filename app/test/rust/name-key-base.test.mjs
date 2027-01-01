// #2479 T06 名字當鍵守門：呼叫參數的認定、和 PR base 比時的有效 base 值。掃描與比對本身的測試在 name-key-guard.test.mjs。
// 要讀 base 提交的測試在暫存資料夾建一個 git repo，走真的讀取。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { callParamHits } from '../helpers/name-key-calls.mjs'
import { BLOCKS, isScanned, scanSources } from '../helpers/name-key-scan.mjs'
import { applyNotPartner, countBlock, grownRows, notPartnerGrowth } from '../helpers/name-key-compare.mjs'
import { changedFiles, readAt, filesToCheck, effectiveBase, growthSinceBase } from '../helpers/name-key-base.mjs'

// ── 呼叫參數：物件要直接傳進呼叫 ──
const FN = 'relay.partner_x'
const EDGE = 'supabase/functions/_shared/x.ts'
const owned = code => callParamHits(code, { file: EDGE, fn: FN, params: ['p_name'] }, [{ index: code.indexOf('p_name') }]).length

test('#2479 T06 呼叫參數：運算式回呼、展開、三元、陣列、邏輯運算裡的物件照算', () => {
  for (const code of ['rpc("partner_x", { p_name: a })', 'call(deps, "partner_x", (u) => ({ p_name: u }))',
    'call(deps, "partner_x", async (u) => ({ ...base, p_name: u }))', 'rpc("partner_x", { ...base, ...(k ? { p_name: a } : {}) })',
    'rpc("partner_x", k ? { p_name: a } : {})', 'rpc("partner_x", k ? {} : { p_name: a })', 'rpc("partner_x", [{ p_name: a }])',
    'rpc("partner_x", extra || { p_name: a })', 'rpc("partner_x", extra ?? { p_name: a })', 'rpc("partner_x", { ...(k && { p_name: a }) })',
    'rpc("partner_x", { ...{ p_name: a } })', 'rpc("partner_x", { body: { p_name: a } })',
    'rpc("partner_x", { p_node: list.map(x => { return x }), p_name: a })']) assert.equal(owned(code), 1, code)
})

test('#2479 T06 呼叫參數：回呼區塊本體、先存變數、function 本體裡的物件不算', () => {
  for (const code of ['call(deps, "partner_x", (u) => { const b = { p_name: u }; return brand_new(b) })',
    'call(deps, "partner_x", (u) => { return { p_name: u } })', 'call(deps, "partner_x", function (u) { return { p_name: u } })',
    'call(deps, "partner_x", (u) => { brand_new({ p_name: u }) })', 'call(deps, "partner_x", (u) => { if (u) { send(u, { p_name: u }) } })',
    'call(deps, "partner_x", (u) => { let b; b = { p_name: u }; return b })', 'call(deps, "partner_x", (u) => { let b; b ||= { p_name: u }; return b })',
    'call(deps, "partner_x", (u) => { const { p_name } = u; return p_name })']) assert.equal(owned(code), 0, code)
})

// ── 和 base 比：暫存 git repo ──
const SRC = 'app/src-tauri/src'
const A = `${SRC}/bridge/a.rs`
const B = `${SRC}/bridge/b.rs`
const KEEP = `${SRC}/bridge/keep.rs`
const ENTRIES = { migrationCutoff: '20990101000000', rust: { files: [] }, js: { files: [], functions: [] }, sql: { functions: [] }, pending: [] }
const line = n => `fn f${n}(){ if w.name == x${n} {} }\n`
const lines = (...n) => n.map(line).join('')
const blocksOf = (counts, block = 'core', rule = 'R2') => ({ [block]: { rules: { [rule]: counts } } })
const baseOf = (blocks, over = {}) => ({ blocks, entries: ENTRIES, notPartner: [], redefine: [], ...over })
const countOf = (result, file, block = 'core', rule = 'R2') => result.blocks[block].rules[rule]?.[file]

function write(dir, files) {
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(dir, file)
    if (text === null) { fs.rmSync(full); continue }
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
  }
}

// before 提交成 base；after 是工作樹上的改動（值是 null＝刪掉）。run 收 repo 資料夾
function inRepo(before, after, run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'name-key-base-'))
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { cwd: dir, stdio: 'pipe' })
  try {
    git('init', '-q', '-b', 'main')
    write(dir, before)
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', 'base')
    write(dir, after)
    git('add', '-A')
    return run(dir)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

// 工作樹內容當 head：掃出來的命中、扣掉 head 清單之後的那批
const headOf = (files, blocks, { notPartner = [], moves = [] } = {}) => {
  const sources = Object.entries(files).map(([file, text]) => ({ file, text }))
  return { blocks, notPartner, moves, hits: applyNotPartner(scanSources(sources, ENTRIES).hits, notPartner).rest }
}
const compare = (dir, base, head) => growthSinceBase({ repo: dir, ref: 'HEAD', base, head, mainPush: false })
const grown = result => result.grew.map(r => [r.block, r.rule, r.file, r.base, r.now])

test('#2479 T06 有效 base 值：基準 3、base 實際 2、head 3 紅；head 2 過', () => {
  const base = baseOf(blocksOf({ [A]: 3 }))
  const more = { [A]: lines(1, 2, 3) }
  assert.deepEqual(grownRows(base.blocks.core.rules, { R2: { [A]: 3 } }), [], '前提：只比兩邊的基準，這組資料是綠的')
  inRepo({ [A]: lines(1, 2) }, more, dir => {
    assert.deepEqual(grown(compare(dir, base, headOf(more, blocksOf({ [A]: 3 })))), [['core', 'R2', A, 2, 3]])
  })
  const same = { [A]: `${lines(1, 2)}// 改一行註解\n` }
  inRepo({ [A]: lines(1, 2) }, same, dir => {
    const result = compare(dir, base, headOf(same, blocksOf({ [A]: 2 })))
    assert.deepEqual([result.grew, result.listed, result.files], [[], [], [A]])
  })
})

test('#9619 有效 base 值：base 基準沒有的格，base 上已有的命中補進基準不算變多；新加的照紅', () => {
  const V = `${SRC}/vendors/claude/x.rs`
  const maps = n => Array.from({ length: n }, (_, i) => `struct S${i} { m: HashMap<String, u8> }\n`).join('')
  const head = (files, n) => headOf(files, blocksOf({ [V]: n }, 'core', 'R4'))
  inRepo({ [V]: maps(2) }, {}, dir => assert.deepEqual(grown(compare(dir, baseOf({}), head({ [V]: maps(2) }, 2))), []))
  inRepo({ [V]: maps(2) }, { [V]: maps(3) }, dir => assert.deepEqual(grown(compare(dir, baseOf({}), head({ [V]: maps(3) }, 3))), [['core', 'R4', V, 2, 3]]))
  inRepo({ [V]: maps(2) }, { [V]: maps(1) }, dir => assert.deepEqual(grown(compare(dir, baseOf({}), head({ [V]: maps(1) }, 1))), []))
  inRepo({}, { [V]: maps(1) }, dir => assert.deepEqual(grown(compare(dir, baseOf({}), head({ [V]: maps(1) }, 1))), [['core', 'R4', V, 0, 1]]))
  inRepo({ [V]: maps(2) }, {}, dir => assert.deepEqual(grown(compare(dir, baseOf({}), head({ [V]: maps(2) }, 3))), [['core', 'R4', V, 2, 3]], '基準灌水超過 base 實際照紅'))
  const inTests = { [V]: `${maps(1)}#[cfg(test)]\nmod tests {\n${maps(1)}}\n` }
  inRepo(inTests, {}, dir => assert.deepEqual(grown(compare(dir, baseOf({}), headOf(inTests, { ...blocksOf({ [V]: 1 }, 'core', 'R4'), ...blocksOf({ [V]: 1 }, 'tests', 'R4') }))), []))
})

test('#9619 搬檔：有 R4 的檔從 bridge 搬到 vendors，moves 登記後數字不變、不算變多', () => {
  const from = `${SRC}/bridge/x.rs`
  const to = `${SRC}/vendors/claude/x.rs`
  const text = 'struct S { m: HashMap<String, u8> }\nstruct T { m: HashMap<String, u8> }\n'
  const moves = [{ from, to, reason: '搬進 vendors' }]
  const head = headOf({ [to]: text }, blocksOf({ [to]: 2 }, 'core', 'R4'), { moves })
  inRepo({ [from]: text }, { [from]: null, [to]: text }, dir => assert.deepEqual(grown(compare(dir, baseOf(blocksOf({ [from]: 2 }, 'core', 'R4')), head)), []))
})

test('#2479 T06 有效 base 值：基準比實際多的差額不能當搬檔額度', () => {
  const base = baseOf(blocksOf({ [A]: 3 }))
  const moves = [{ from: A, to: B, reason: '拆檔' }]
  const before = { [A]: lines(1, 2) }   // 基準寫 3、實際 2
  const after = { [A]: lines(1, 2), [B]: line(1) }
  const head = headOf(after, blocksOf({ [A]: 2, [B]: 1 }), { moves })
  inRepo(before, after, dir => assert.deepEqual(grown(compare(dir, base, head)), [['core', 'R2', B, 0, 1]]))
  const real = { [A]: line(2), [B]: line(1) }   // 真的搬過去
  inRepo(before, real, dir => assert.deepEqual(compare(dir, base, headOf(real, blocksOf({ [A]: 1, [B]: 1 }), { moves })).grew, []))
})

const listedEntry = count => ({ rule: 'R2', file: A, text: 'w.name == x', count, reason: '假資料' })

test('#2479 T06 有效 base 值：非夥伴名清單多於 base 實際時，補回同樣文字的行會紅', () => {
  const base = baseOf({}, { notPartner: [listedEntry(2)] })
  const after = { [A]: lines(1, 2) }
  const head = headOf(after, {}, { notPartner: [listedEntry(2)] })
  assert.deepEqual(notPartnerGrowth(base.notPartner, head.notPartner), [], '前提：只比兩邊的清單是綠的')
  inRepo({ [A]: line(1) }, after, dir => assert.equal(compare(dir, base, head).listed.length, 1))
  inRepo({ [A]: line(1) }, { [A]: line(2) }, dir => {
    assert.deepEqual(compare(dir, base, headOf({ [A]: line(2) }, {}, { notPartner: [listedEntry(1)] })).listed, [])
  })
})

test('#2479 T06 有效 base 值：base 清單放行中的命中不算可用額度，原樣保留不會紅', () => {
  const base = baseOf(blocksOf({ [A]: 2 }), { notPartner: [listedEntry(1)].map(e => ({ ...e, text: 'w.name == x9' })) })
  const before = { [A]: lines(9, 1) }   // 清單放行 1 處、基準寫 2、其他實際只有 1
  const head = (files, n) => headOf(files, blocksOf({ [A]: n }), { notPartner: base.notPartner })
  const more = { [A]: lines(9, 1, 2) }
  inRepo(before, more, dir => assert.deepEqual(grown(compare(dir, base, head(more, 2))), [['core', 'R2', A, 1, 2]]))
  const same = { [A]: lines(1, 9) }
  inRepo(before, same, dir => assert.deepEqual([compare(dir, base, head(same, 1)).grew, compare(dir, base, head(same, 1)).listed], [[], []]))
})

const OLD_SQL = 'supabase/migrations/20980101000000_first.sql'
const SQL = 'create or replace function relay.partner_x(p_name text) returns void language sql as $$ select 1 $$;\n'
const call = n => `await call(deps, "partner_x", { p_name: a${n} });\n`
const other = n => `rpc("y", { p_agent: b${n} });\n`
const entry = (file, count) => ({ file, fn: FN, count, reason: '假資料', task: 'E2' })

test('#2479 T06 有效 base 值：redefine.json 登記的呼叫不算可用額度，原樣保留不會紅', () => {
  const base = baseOf(blocksOf({ [EDGE]: 2 }, 'supabase', 'R7'), { redefine: [entry(EDGE, 1)] })
  const before = { [OLD_SQL]: SQL, [EDGE]: call(1) + other(1) }   // 基準寫 2、登記放行 1、其他實際只有 1
  inRepo(before, { [EDGE]: call(1) + other(1) + other(2) }, dir => {
    const result = effectiveBase({ repo: dir, ref: 'HEAD', base, head: { blocks: base.blocks, moves: [] }, mainPush: false })
    assert.equal(countOf(result, EDGE, 'supabase', 'R7'), 1)
  })
  const exact = baseOf(blocksOf({ [EDGE]: 1 }, 'supabase', 'R7'), { redefine: [entry(EDGE, 1)] })
  inRepo(before, { [EDGE]: `${call(1)}${other(1)}// 改一行註解\n` }, dir => {
    const result = effectiveBase({ repo: dir, ref: 'HEAD', base: exact, head: { blocks: exact.blocks, moves: [] }, mainPush: false })
    assert.deepEqual([countOf(result, EDGE, 'supabase', 'R7'), result.files], [1, [EDGE]])
  })
})

test('#2479 T06 有效 base 值：redefine.json 登記的 migration 函式本體不算可用額度', () => {
  const file = 'supabase/migrations/20990102000000_new.sql'
  const text = `${SQL.replace('select 1', 'select p_name')}select p_name;\n`
  const base = baseOf(blocksOf({ [file]: 9 }, 'supabase', 'R7'), { redefine: [entry(file, 2)] })
  inRepo({ [file]: text }, { [file]: `${text}-- 改一行註解\n` }, dir => {
    const result = effectiveBase({ repo: dir, ref: 'HEAD', base, head: { blocks: base.blocks, moves: [] }, mainPush: false })
    assert.equal(countOf(result, file, 'supabase', 'R7'), 1, '函式裡 2 處放行，函式外 1 處照算')
  })
})

test('#2479 T06 base 讀取：改過的檔重算、base 沒有的檔是 0、中文與空白檔名照讀', () => {
  const odd = `${SRC}/bridge/中文 檔.rs`
  const base = baseOf(blocksOf({ [A]: 5, [B]: 4, [odd]: 3, [KEEP]: 7 }))
  const before = { [A]: line(1), [odd]: line(2), [KEEP]: line(3) }
  inRepo(before, { [A]: lines(1, 4), [B]: line(5), [odd]: lines(2, 6) }, dir => {
    const result = effectiveBase({ repo: dir, ref: 'HEAD', base, head: { blocks: base.blocks, moves: [] }, mainPush: false })
    assert.deepEqual([A, B, odd, KEEP].map(f => countOf(result, f)), [1, 0, 1, 7], '沒改到、基準也沒變的檔照 base 基準')
    assert.deepEqual([...result.files].sort(), [A, B, odd].sort())
    assert.deepEqual(readAt(dir, 'HEAD', [B, odd, `${SRC}/bridge`, A]), [{ file: odd, text: line(2) }, { file: A, text: line(1) }])
  })
})

test('#2479 T06 base 讀取：搬檔改名時舊路徑也列在差異清單', () => {
  inRepo({ [A]: lines(1, 2, 3, 4) }, { [A]: null, [B]: lines(1, 2, 3, 4) }, dir => {
    assert.deepEqual(changedFiles(dir, 'HEAD').sort(), [A, B])
  })
})

test('#2479 T06 要重算的檔：沒改到、但基準值不同的檔一樣取 base 實際', () => {
  const base = baseOf(blocksOf({ [A]: 3 }))
  inRepo({ [A]: lines(1, 2) }, {}, dir => {
    assert.deepEqual(changedFiles(dir, 'HEAD'), [], '前提：程式沒有差異')
    const result = effectiveBase({ repo: dir, ref: 'HEAD', base, head: { blocks: blocksOf({ [A]: 4 }), moves: [] }, mainPush: false })
    assert.equal(countOf(result, A), 2)
  })
})

test('#2479 T06 要重算的檔：搬檔清單的來源與新位置一樣取 base 實際', () => {
  const base = baseOf(blocksOf({ [A]: 3, [B]: 2 }))
  inRepo({ [A]: lines(1, 2), [B]: line(3) }, {}, dir => {
    const result = effectiveBase({ repo: dir, ref: 'HEAD', base, head: { blocks: base.blocks, moves: [{ from: A, to: B }] }, mainPush: false })
    assert.deepEqual([countOf(result, A), countOf(result, B)], [2, 1])
  })
})

test('#2479 T06 要重算的檔：三種來源合在一起、不重複', () => {
  const files = filesToCheck({
    changed: ['改過.rs', '兩邊.rs'], moves: [{ from: '來源.rs', to: '兩邊.rs' }],
    baseBlocks: blocksOf({ '少了.rs': 1, '一樣.rs': 1, '兩邊.rs': 2 }), headBlocks: blocksOf({ '一樣.rs': 1, '多了.rs': 1, '兩邊.rs': 3 }),
  })
  assert.deepEqual(files.sort(), ['改過.rs', '兩邊.rs', '來源.rs', '少了.rs', '多了.rs'].sort())
})

test('#2479 T06 有效 base 值：每一格是「區塊×規則×檔」，同一個檔的正式區與測試區分開取', () => {
  const text = `${line(1)}#[cfg(test)]\nmod tests {\n  ${line(2)}  ${line(3)}}\n`
  const base = baseOf({ ...blocksOf({ [A]: 2 }), tests: { rules: { R2: { [A]: 1 }, R5: { [A]: 4 } } } })
  assert.deepEqual(countBlock(scanSources([{ file: A, text }], ENTRIES).hits, 'tests'), { R2: { [A]: 2 } }, '前提：測試區實際 2 處')
  inRepo({ [A]: text }, { [A]: `${text}// 改一行註解\n` }, dir => {
    const result = effectiveBase({ repo: dir, ref: 'HEAD', base, head: { blocks: base.blocks, moves: [] }, mainPush: false })
    assert.deepEqual([countOf(result, A), countOf(result, A, 'tests'), countOf(result, A, 'tests', 'R5')], [1, 1, 0])
    assert.deepEqual(Object.keys(result.blocks), [...BLOCKS])
  })
})

test('#2479 T06 推 main 那一輪照 base 的基準比（少了只警告的處置不受影響）', () => {
  const base = baseOf(blocksOf({ [A]: 3 }), { notPartner: [listedEntry(5)] })
  inRepo({ [A]: lines(1, 2) }, {}, dir => {
    const head = { blocks: base.blocks, notPartner: base.notPartner, moves: [{ from: A, to: B }], hits: [] }
    const options = { repo: dir, ref: 'HEAD', base, head }
    assert.deepEqual(growthSinceBase({ ...options, mainPush: true }), { grew: [], listed: [], files: [] })
    const pr = growthSinceBase({ ...options, mainPush: false })
    assert.deepEqual([pr.grew.length, pr.listed.length], [1, 1], '前提：同一組資料在 PR 上會紅')
  })
})

test('#2479 T06 守門自己的檔逐一列名：新的測試檔與 helper 不掃，名字相近的別的檔照掃', () => {
  const dir = 'app/test'
  const mine = fs.readdirSync(new URL('../helpers/', import.meta.url)).filter(f => f.startsWith('name-key-')).map(f => `${dir}/helpers/${f}`)
  assert.ok(mine.length >= 13)
  for (const file of [...mine, `${dir}/ui/name-key-guard.test.mjs`, `${dir}/rust/name-key-base.test.mjs`]) assert.equal(isScanned(file, ENTRIES.migrationCutoff), false, file)
  for (const file of [`${dir}/name-key-other.test.mjs`, `${dir}/helpers/name-key-other.mjs`]) assert.equal(isScanned(file, ENTRIES.migrationCutoff), true, file)
})
