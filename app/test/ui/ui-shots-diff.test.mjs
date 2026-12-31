// 畫面截圖比對（#1763 T2）的純邏輯測試：不開瀏覽器。PNG 用程式合成（含 filter 0–4）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import zlib from 'node:zlib'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'
import {
  DEFAULT_COLOR_TOLERANCE, DEFAULT_PIXEL_TOLERANCE, cjkProbeSource, cjkVerdict, clockSource, compareImages, coverage, crc32, decodePng, diffLines, encodePng,
  formatReport, isMonochrome, pageOf, parseShard, parseShotArgs, shardScenarios, rowStatus, sampleScenarios, scenarioGroup, scenarioWidth, shotScenarios, sideBySide, snapshotSource, strictFailed, toolBroken, UNSTABLE_SCENARIOS,
} from '../smoke/shots/ui-shots-lib.mjs'

const make = (w, h, fn) => { const data = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(fn(x, y), (y * w + x) * 4); return { width: w, height: h, data } }
const solid = (w, h, c) => make(w, h, () => c)

// 手工編一張指定 filter 的 PNG（RGBA 或 RGB），用來驗證解碼器的五種 filter 都對
const chunkOf = (type, body) => { const b = Buffer.alloc(12 + body.length); b.writeUInt32BE(body.length, 0); b.write(type, 4, 'latin1'); Buffer.from(body).copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + body.length)), 8 + body.length); return b }
const pngWithFilter = (img, filter, ch = 4) => {
  const stride = img.width * ch, raw = Buffer.alloc((stride + 1) * img.height)
  const px = (x, y, c) => (x < 0 || y < 0) ? 0 : img.data[(y * img.width + x) * 4 + c]
  for (let y = 0; y < img.height; y++) {
    raw[y * (stride + 1)] = filter
    for (let x = 0; x < img.width; x++) for (let c = 0; c < ch; c++) {
      const cur = px(x, y, c), a = px(x - 1, y, c), b = px(x, y - 1, c), cc = px(x - 1, y - 1, c)
      let pred = 0
      if (filter === 1) pred = a; else if (filter === 2) pred = b; else if (filter === 3) pred = (a + b) >> 1
      else if (filter === 4) { const p = a + b - cc, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - cc); pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : cc }
      raw[y * (stride + 1) + 1 + x * ch + c] = (cur - pred) & 255
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(img.width, 0); ihdr.writeUInt32BE(img.height, 4); ihdr[8] = 8; ihdr[9] = ch === 4 ? 6 : 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunkOf('IHDR', ihdr), chunkOf('IDAT', zlib.deflateSync(raw)), chunkOf('IEND', Buffer.alloc(0))])
}

test('crc32：已知值（"123456789" = cbf43926）', () => assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926))

test('PNG：五種 filter 的 RGBA 都解得回原圖', () => {
  const img = make(7, 5, (x, y) => [(x * 37 + y * 11) & 255, (x * 5 + y * 91) & 255, (x * y * 13) & 255, 255 - ((x + y) & 3)])
  for (const f of [0, 1, 2, 3, 4]) assert.deepEqual(decodePng(pngWithFilter(img, f)).data, img.data, `filter ${f}`)
})
test('PNG：RGB（沒有透明）解成不透明 RGBA；encode 後再 decode 不變', () => {
  const img = make(6, 4, (x, y) => [x * 40, y * 60, 7, 255])
  assert.deepEqual(decodePng(pngWithFilter(img, 4, 3)).data, img.data)
  const back = decodePng(encodePng(img))
  assert.equal(back.width, 6); assert.equal(back.height, 4); assert.deepEqual(back.data, img.data)
})
test('PNG：壞檔給清楚的錯誤', () => {
  assert.throws(() => decodePng(Buffer.from('not a png at all')), /不是 PNG/)
  const ok = encodePng(solid(3, 3, [1, 2, 3, 255]))
  assert.throws(() => decodePng(ok.subarray(0, ok.length - 20)), /截斷|長度|incomplete|unexpected/i)
})

test('像素比對：合成兩張圖，差異像素數正好等於預期', () => {
  const a = solid(40, 30, [255, 255, 255, 255])
  const b = solid(40, 30, [255, 255, 255, 255])
  let expected = 0
  for (let y = 5; y < 9; y++) for (let x = 10; x < 17; x++) { b.data.set([0, 0, 0, 255], (y * 40 + x) * 4); expected++ }
  const r = compareImages(a, b)
  assert.equal(r.diff, expected); assert.equal(r.total, 1200); assert.equal(r.ratio, expected / 1200); assert.equal(r.maxDelta, 255)
  assert.equal(r.diffImage.width, 40)
  // 差異圖：不同的像素是紅、相同的是淺灰
  const at = (x, y) => [...r.diffImage.data.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)]
  assert.deepEqual(at(10, 5), [255, 0, 64, 255])
  assert.ok(at(0, 0)[0] > 200 && at(0, 0)[0] === at(0, 0)[1])
})
test('像素比對：同一張圖 0 差異；色差容忍度生效；尺寸不同＝整張不同', () => {
  const a = make(8, 8, (x, y) => [x * 30, y * 30, 100, 255])
  assert.equal(compareImages(a, a).diff, 0)
  const b = make(8, 8, (x, y) => [x * 30 + (x === 3 ? 3 : 0), y * 30, 100, 255])
  assert.equal(compareImages(a, b).diff, 8)
  assert.equal(compareImages(a, b, { colorTolerance: 3 }).diff, 0, '差 3 且容忍 3 就不算')
  assert.equal(compareImages(a, b, { colorTolerance: 2 }).diff, 8)
  const c = compareImages(a, solid(8, 9, [0, 0, 0, 255]))
  assert.equal(c.sizeMismatch, true); assert.equal(c.ratio, 1)
  assert.equal(DEFAULT_COLOR_TOLERANCE, 0); assert.equal(DEFAULT_PIXEL_TOLERANCE, 0.001)
})
test('像素比對：900x640 的速度只做記錄（不設門檻，只確認有跑完且結果對）', () => {
  const a = make(900, 640, (x, y) => [x & 255, y & 255, (x ^ y) & 255, 255]), b = make(900, 640, (x, y) => [x & 255, y & 255, (x ^ y) & 255, 255])
  b.data[4] ^= 1
  const t = process.hrtime.bigint()
  const r = compareImages(a, b, { makeImage: false })
  const ms = Number(process.hrtime.bigint() - t) / 1e6
  assert.equal(r.diff, 1); assert.equal(r.diffImage, null)
  console.log(`  # 900x640 逐像素比對 ${ms.toFixed(1)} ms`)
})
test('單色判斷（R9：空白頁）與並排圖', () => {
  assert.equal(isMonochrome(solid(5, 5, [9, 9, 9, 255])), true)
  assert.equal(isMonochrome(make(5, 5, (x, y) => [x === 4 && y === 4 ? 1 : 0, 0, 0, 255])), false)
  const s = sideBySide([solid(3, 2, [1, 1, 1, 255]), solid(4, 5, [2, 2, 2, 255])], 2)
  assert.equal(s.width, 9); assert.equal(s.height, 5)
  assert.deepEqual([...s.data.subarray(0, 4)], [1, 1, 1, 255])
  assert.deepEqual([...s.data.subarray((0 * 9 + 5) * 4, (0 * 9 + 5) * 4 + 4)], [2, 2, 2, 255])
})

test('結構快照差異：相同＝0；改一行＝移除 1 加入 1；增刪；順序固定', () => {
  const a = ['div @0,0 10x10 | f-size=12px', 'span @0,20 5x5 "設定" | color=red', 'p @0,40 5x5 | ']
  assert.deepEqual(diffLines(a, [...a]), { removed: [], added: [], text: '' })
  const b = [...a]; b[1] = 'span @0,20 5x5 "設定" | color=blue'
  const d = diffLines(a, b)
  assert.deepEqual(d.removed, [a[1]]); assert.deepEqual(d.added, [b[1]])
  assert.match(d.text, /^- span.*red\n\+ span.*blue\n$/)
  assert.deepEqual(diffLines(a, a.slice(0, 2)).removed, [a[2]])
  assert.deepEqual(diffLines(a.slice(1), a).added, [a[0]])
  assert.equal(diffLines([], a).added.length, 3)
})
test('結構快照差異：很大的差異退回集合差、不會卡住', () => {
  const a = Array.from({ length: 3000 }, (_, i) => `a${i}`), b = Array.from({ length: 3000 }, (_, i) => `b${i}`)
  const d = diffLines(a, b)
  assert.equal(d.removed.length, 3000); assert.equal(d.added.length, 3000)
})
test('結構快照的頁面端原始碼：能解析；不列 class／id；排序固定', () => {
  const src = snapshotSource()
  assert.doesNotThrow(() => new vm.Script(src))
  assert.ok(!/className|getAttribute\('class'\)|\.id\b/.test(src), '不能把 class／id 放進快照')
  assert.ok(src.includes('Math.round') && src.includes('rows.sort'))
  for (const p of ['font-size', 'color', 'background-color', 'min-height', 'padding']) assert.ok(src.includes(p), p)
})
test('假的現在時間：Date.now 與 new Date() 從固定值起算、其他 Date 用法照舊', () => {
  const ctx = vm.createContext({ performance, globalThis: null })
  ctx.globalThis = ctx
  vm.runInContext(`globalThis.Date = Date;` + clockSource(Date.UTC(2026, 10, 1)), ctx)
  const fixed = Date.UTC(2026, 10, 1)
  const n = vm.runInContext('Date.now()', ctx)
  assert.ok(n >= fixed && n < fixed + 1000, `Date.now ${n}`)
  const d = vm.runInContext('new Date()', ctx)
  assert.ok(d.getTime() >= fixed && d.getTime() < fixed + 1000)
  assert.equal(vm.runInContext('new Date(2020, 0, 2).getFullYear()', ctx), 2020)
  assert.equal(vm.runInContext('new Date("2021-05-06T00:00:00Z").getTime()', ctx), Date.UTC(2021, 4, 6))
  assert.equal(vm.runInContext('new Date() instanceof Date', ctx), true)
  assert.equal(vm.runInContext('Date.UTC(2000, 0, 1)', ctx), Date.UTC(2000, 0, 1))
})

test('中文字檢查：寬度差夠大＝有畫；幾乎相同＝缺字型；量不到＝失敗', () => {
  assert.equal(cjkVerdict({ cjkWidth: 192, tofuWidth: 124 }).ok, true)
  const same = cjkVerdict({ cjkWidth: 192, tofuWidth: 192 })
  assert.equal(same.ok, false); assert.match(same.why, /CJK 字型/)
  assert.equal(cjkVerdict({ cjkWidth: 192, tofuWidth: 190 }).ok, false, '差 1% 算缺字')
  assert.equal(cjkVerdict({ cjkWidth: 192, tofuWidth: 150, pixelsIdentical: true }).ok, false, '像素一模一樣也算缺字')
  assert.equal(cjkVerdict({ cjkWidth: 192, tofuWidth: 150, pixelsIdentical: false }).ok, true)
  // 有 CJK 字型時方框與中文同寬（runner 實測 192／192），但字形不同：不能當缺字
  assert.equal(cjkVerdict({ cjkWidth: 192, tofuWidth: 192, pixelsIdentical: false }).ok, true)
  assert.equal(cjkVerdict({ cjkWidth: 192, tofuWidth: 192, pixelsIdentical: true }).ok, false)
  for (const bad of [{}, { cjkWidth: 0, tofuWidth: 5 }, { cjkWidth: NaN, tofuWidth: 5 }, { cjkWidth: 5, tofuWidth: undefined }]) assert.equal(cjkVerdict(bad).ok, false)
  assert.doesNotThrow(() => new vm.Script(cjkProbeSource()))
})

test('命令列：必要參數、預設值、錯誤', () => {
  const o = parseShotArgs(['--base', 'a', '--new=b', '--only', 'm-a,list-b', '--limit', '5', '--strict', '--pixel-tolerance', '0.01'])
  assert.deepEqual([o.base, o.new, o.only, o.limit, o.strict, o.pixelTolerance], ['a', 'b', ['m-a', 'list-b'], 5, true, 0.01])
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b']).pixelTolerance, 0.001)
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b']).strict, false)
  assert.throws(() => parseShotArgs(['--base', 'a']), /--new/)
  assert.throws(() => parseShotArgs(['--base', 'a', '--new', 'b', '--zzz']), /不認得/)
  assert.throws(() => parseShotArgs(['--base', 'a', '--new', 'b', '--pixel-tolerance', '2']), /0～1/)
  assert.equal(parseShotArgs(['--list']).list, true)
})

test('情境：種子是帶 shot 的子集；矩陣涵蓋 412／360／900 與三套外觀；--limit 輪流取各組', () => {
  const all = shotScenarios(SCENARIOS)
  assert.ok(all.length > 100 && all.every(s => s.shot))
  assert.equal(new Set(all.map(s => s.name)).size, all.length, '情境名稱不重複（輸出檔用名稱）')
  assert.deepEqual(coverage(all).missing, [])
  assert.deepEqual(coverage(all.filter(s => s.phone === true)).missing, ['電腦 900'])
  assert.ok(!all.some(s => s.name in UNSTABLE_SCENARIOS), '不穩定的情境預設排除')
  const fake = 'list-msg-ref'
  UNSTABLE_SCENARIOS[fake] = '測試暫放的排除原因'
  try {
    const without = shotScenarios(SCENARIOS)
    assert.ok(!without.map(({ name }) => name).includes(fake), '排除表裡的情境預設不挑')
    assert.ok(shotScenarios(SCENARIOS, [], { includeUnstable: true }).length > without.length, '加了 includeUnstable 才挑得到')
  } finally {
    delete UNSTABLE_SCENARIOS[fake]
  }
  assert.ok(shotScenarios(SCENARIOS, [], { includeUnstable: true }).length >= all.length)
  for (const n of Object.keys(UNSTABLE_SCENARIOS)) assert.ok(SCENARIOS.some(s => s.name === n && s.shot), `${n} 要真的存在，不然排除名單是死的`)
  assert.deepEqual(shotScenarios(SCENARIOS, ['list-replace-card']).map(s => s.name), ['list-replace-card'])
  const few = sampleScenarios(all, 24)
  assert.equal(few.length, 24)
  const groups = new Set(few.map(s => `${s.page}|${s.width ?? ''}|${s.state.skin ?? 'aero'}`))
  assert.ok(groups.size >= 12, `限量時要盡量涵蓋各組（${groups.size} 組）`)
  assert.deepEqual(sampleScenarios(all, 24), few, '挑選是固定的')
  assert.equal(sampleScenarios(all, 0), all)
})

test('報告：每情境一行；有差異標出；中文字警告在最上面；耗時；錯誤與單色', () => {
  const rows = [
    { name: 'a', page: 'pages/m/m.html', width: 412, skin: 'aero', structDiff: 0, pixel: { ratio: 0, sizeMismatch: false } },
    { name: 'b', page: 'pages/list/list.html', width: 900, skin: 'modern', structDiff: 4, pixel: { ratio: 0.0123, sizeMismatch: false } },
    { name: 'c', page: 'pages/m/m.html', width: 360, skin: 'line', error: '沒有掛上 | x' },
    { name: 'd', page: 'pages/m/m.html', width: 360, skin: 'line', structDiff: 0, pixel: { ratio: 0, sizeMismatch: false }, blank: true },
    { name: 'e', page: 'pages/m/m.html', width: 360, skin: 'line', structDiff: 0, pixel: { ratio: 0.0005, sizeMismatch: false } },
  ]
  const md = formatReport({ rows, meta: { base: 'B', new: 'N', seconds: 50 }, cjk: { ok: false, why: '沒有 CJK 字型' }, opts: {} })
  assert.match(md.split('\n').slice(0, 4).join('\n'), /🔴 警告：中文字沒有確實畫出來/)
  assert.match(md, /\| a \| pages\/m\/m\.html \| 412 \| aero \| 0 \| 0\.000% \| 通過 \|/)
  assert.match(md, /\| b \| pages\/list\/list\.html \| 900 \| modern \| 4 \| 1\.230% \| \*\*有差異\*\* \|/)
  assert.match(md, /\*\*錯誤\*\*：沒有掛上 \\\| x/)
  assert.match(md, /單色/)
  assert.match(md, /\| e \|.*\| 通過 \|/, '0.05% 在容忍度 0.1% 以內')
  assert.match(md, /有差異或錯誤 3 個；耗時 50 秒（每情境平均 10\.0 秒/)
  assert.equal(formatReport({ rows: [], meta: { skipped: '找不到 Chrome' } }).includes('已略過：找不到 Chrome'), true)
  assert.ok(!formatReport({ rows, cjk: { ok: true, why: 'x' } }).includes('🔴'))
})
test('--strict 的判定：全過＝不失敗；任一差異、中文字失敗、數量對不上＝失敗', () => {
  const ok = [{ name: 'a', structDiff: 0, pixel: { ratio: 0 } }]
  assert.equal(strictFailed({ rows: ok, cjk: { ok: true } }), false)
  assert.equal(strictFailed({ rows: [{ ...ok[0], structDiff: 1 }], cjk: { ok: true } }), true)
  assert.equal(strictFailed({ rows: [{ ...ok[0], pixel: { ratio: 0.5 } }], cjk: { ok: true } }), true)
  assert.equal(strictFailed({ rows: ok, cjk: { ok: false } }), true)
  assert.equal(strictFailed({ rows: ok, cjk: { ok: true }, countMismatch: true }), true)
  assert.equal(rowStatus({ pixel: { sizeMismatch: true, ratio: 1 } }), 'diff')
})

test('#3483 新版探測沒走完：不通過，「故意的差異」清單蓋不過去；只有基準沒走完照舊判差異', () => {
  const why = '抽屜：找不到「重新登入」鈕'
  const listed = { name: 'm-relogin', structDiff: 9, pixel: { ratio: 0.5 }, intended: '3481.json' }
  assert.equal(rowStatus(listed), 'intended')
  assert.equal(rowStatus({ ...listed, newProbe: why }), 'probe')
  assert.equal(rowStatus({ ...listed, baseProbe: why }), 'intended')
  assert.equal(rowStatus({ name: 'x', structDiff: 0, pixel: { ratio: 0 }, newProbe: why }), 'probe')
  assert.equal(rowStatus({ name: 'x', error: 'e', newProbe: why }), 'error')
  assert.equal(strictFailed({ rows: [listed], cjk: { ok: true } }), false)
  assert.equal(strictFailed({ rows: [{ ...listed, newProbe: why }], cjk: { ok: true } }), true)
  assert.equal(strictFailed({ rows: [{ name: 'x', structDiff: 0, pixel: { ratio: 0 }, newProbe: why }], cjk: { ok: true } }), true)
})
test('#3483 報告：新版探測沒走完寫原因；基準沒走完在最上面標明差異圖不是前後對照；沒有就不出現', () => {
  const why = '抽屜：找不到「重新登入」鈕'
  const at = { page: 'pages/m/m.html', width: 412, skin: 'aero', structDiff: 9, pixel: { ratio: 0.5, sizeMismatch: false } }
  const rows = [
    { ...at, name: 'new-fail', newProbe: why, intended: '3481.json' },
    { ...at, name: 'base-fail', baseProbe: why },
    { ...at, name: 'fine', structDiff: 0, pixel: { ratio: 0, sizeMismatch: false } },
  ]
  const intended = { names: new Map([['new-fail', { file: '3481.json', reason: '改版' }]]), problems: [] }
  const md = formatReport({ rows, meta: { base: 'B', new: 'N' }, opts: {}, intended })
  assert.match(md, /\| new-fail \|.*\*\*新版探測沒走完：抽屜：找不到「重新登入」鈕\*\*/)
  assert.doesNotMatch(md, /\| new-fail \|.*故意的差異/)
  assert.doesNotMatch(md, /故意的差異（已指名、放行）/)
  const top = md.split('\n').slice(0, 8).join('\n')
  assert.match(top, /新版探測沒走完.*「故意的差異」清單蓋不過去.*new-fail（抽屜：找不到「重新登入」鈕）/)
  assert.match(top, /基準探測沒走完，差異圖不是前後對照，請直接看新版原圖.*base-fail（抽屜：找不到「重新登入」鈕）/)
  assert.doesNotMatch(top, /基準探測沒走完[^\n]*new-fail/)
  assert.doesNotMatch(top, /新版探測沒走完[^\n]*base-fail/)
  assert.match(md, /有差異或錯誤 2 個/)
  assert.doesNotMatch(formatReport({ rows: [rows[2]], meta: {}, opts: {} }), /探測沒走完/)
})

test('--limit 60（CI 用）：設定頁基準情境自成一組，輪得到；原本各組也都還在（#1763 T3）', () => {
  const all = shotScenarios(SCENARIOS)
  const pick = sampleScenarios(all, 60)
  const set = pick.filter(s => s.probe?.setPage)
  assert.ok(set.length >= 8, `限量 60 時設定頁情境太少：${set.length}`)
  const kinds = new Set(set.map(s => `${s.phone ? '手機' : '電腦'}|${s.width}|${s.state.skin ?? 'aero'}`))
  for (const k of ['電腦|900|aero', '電腦|900|modern', '電腦|900|line', '手機|412|aero', '手機|412|modern', '手機|412|line', '手機|360|aero']) assert.ok(kinds.has(k), `限量 60 時設定頁情境沒有輪到 ${k}`)
  const old = new Set(all.filter(s => !s.probe?.setPage).map(scenarioGroup))
  const got = new Set(pick.filter(s => !s.probe?.setPage).map(scenarioGroup))
  assert.deepEqual([...old].filter(k => !got.has(k)), [], '限量 60 時原本的組沒有被擠掉')
})

test('#3797 --limit 抽樣：shots-intended 登記的情境一律納入、加在 limit 之外，抽到的那批不被擠掉', () => {
  const all = shotScenarios(SCENARIOS)
  const plain = sampleScenarios(all, 60)
  const missed = all.filter(s => !plain.includes(s)).slice(0, 3)
  assert.equal(missed.length, 3, '要有沒被抽到的真情境可驗，不然這支守門是空的')
  const ops = all.filter(s => s.probe?.width390 === 'chat-ops')
  assert.deepEqual(ops.map(s => s.state.skin ?? 'aero').sort(), ['aero', 'line', 'modern'], '窄版選單情境三外觀都要在候選清單裡')
  const must = [...missed.map(s => s.name), 'list-390-chat-ops-aero', 'list-390-chat-ops-modern', 'list-390-chat-ops-line']
  const pick = sampleScenarios(all, 60, must)
  for (const s of [...missed, ...ops]) assert.ok(pick.includes(s), '登記的情境要在抽樣裡')
  for (const s of plain) assert.ok(pick.includes(s), '原本抽到的不被登記情境擠掉')
  assert.equal(pick.length, plain.length + [...missed, ...ops].filter(s => !plain.includes(s)).length, '只多出沒被抽到的登記情境，limit 本身不放寬')
  assert.deepEqual(pick, all.filter(s => pick.includes(s)), '回傳依原順序')
  assert.deepEqual(sampleScenarios(all, 60, ['不在清單裡的情境']), plain, '不在候選清單裡的不硬加（--only／--page 篩掉的照舊）')
  assert.equal(sampleScenarios(all, 0, must), all)
})

// 工具自己壞了，不能被當成「沒有差異」（調查員一審 #1793）
test('toolBroken：略過、整體出錯、中文字檢查沒量到或失敗都算壞了；正常與一般差異不算', () => {
  assert.match(toolBroken({ meta: { skipped: '找不到 Chrome' } }), /沒有跑：找不到 Chrome/)
  assert.match(toolBroken({ rows: [{ name: '(整體)', error: '連線斷了' }] }), /整體出錯：連線斷了/)
  assert.match(toolBroken({ rows: [{ name: 'a' }], cjk: { ok: false, missing: true, why: '一次都沒量到' } }), /一次都沒量到/)
  assert.match(toolBroken({ rows: [{ name: 'a' }], cjk: { ok: false, why: '沒有 CJK 字型' } }), /中文字檢查失敗/)
  assert.equal(toolBroken({ rows: [{ name: 'a', structDiff: 3 }], cjk: { ok: true, why: 'x' } }), '')
  assert.equal(toolBroken({}), '')
})
test('報告：工具壞了時最上面有醒目橫幅；0 個情境不印「有差異或錯誤 0 個」', () => {
  const skipped = formatReport({ rows: [], meta: { skipped: '找不到 Chrome' } })
  assert.match(skipped.split('\n').slice(0, 3).join('\n'), /🔴 比對工具自己壞了.*沒有跑：找不到 Chrome/)
  assert.ok(!skipped.includes('有差異或錯誤 0 個'))
  assert.match(skipped, /沒有跑任何情境/)
  const noCjk = formatReport({ rows: [{ name: 'a', structDiff: 0, pixel: { ratio: 0 } }], cjk: { ok: false, missing: true, why: '中文字檢查一次都沒量到' } })
  assert.match(noCjk, /🔴 比對工具自己壞了/)
  assert.ok(!formatReport({ rows: [{ name: 'a', structDiff: 0, pixel: { ratio: 0 } }], cjk: { ok: true, why: 'x' } }).includes('比對工具自己壞了'))
})
test('主程式：找不到瀏覽器＝結束碼 3（不是 0），並寫出帶橫幅的報告與 ::warning::（不論有沒有 --strict）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-shots-nobrowser-'))
  const ui = fileURLToPath(new URL('../../ui/', import.meta.url))
  const script = fileURLToPath(new URL('../smoke/shots/ui-shots.mjs', import.meta.url))
  for (const extra of [[], ['--strict']]) {
    const r = spawnSync(process.execPath, [script, '--base', ui, '--new', ui, '--out', dir, '--browser', path.join(dir, 'no-such-chrome.exe'), ...extra], { encoding: 'utf8' })
    assert.equal(r.status, 3, `${extra.join(' ')}：${r.stdout}${r.stderr}`)
    assert.match(r.stdout, /::warning::畫面截圖比對沒有跑/)
    assert.match(fs.readFileSync(path.join(dir, 'report.md'), 'utf8'), /🔴 比對工具自己壞了/)
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

test('#9307 --jobs n：每一份各開一個自己的瀏覽器，不在同一個瀏覽器裡開好幾個分頁', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-shots-jobs-'))
  const ui = fileURLToPath(new URL('../../ui/', import.meta.url))
  const script = fileURLToPath(new URL('../smoke/shots/ui-shots.mjs', import.meta.url))
  for (const [args, want] of [[['--jobs', '3'], 3], [[], 1], [['--jobs', '3', '--shard', `1/${shotScenarios(SCENARIOS).length}`], 1]]) {
    const r = spawnSync(process.execPath, [script, '--base', ui, '--new', ui, '--out', dir, '--browser', process.execPath, ...args], { encoding: 'utf8' })
    assert.equal(new Set(r.stdout.match(/（PID \d+）/g)).size, want, r.stdout)
    assert.equal(r.status, 3, `瀏覽器開不起來要算工具自己壞了：${r.stdout}${r.stderr}`)
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

test('#3251 --page／--shard i/n：只挑一頁；各片互不重疊、合起來剛好是全部；壞格式有清楚的錯', () => {
  const picked = shotScenarios(SCENARIOS, [], { page: 'list' })
  assert.ok(picked.length >= 6 && picked.every(s => pageOf(s) === 'list'), '至少要有 6 個情境，6 片才都分得到')
  assert.ok(shotScenarios(SCENARIOS).length > picked.length, '還有別的頁面，--page 真的有篩')
  for (const total of [1, 4, 6]) {
    const parts = Array.from({ length: total }, (_, i) => shardScenarios(picked, { index: i + 1, total }).map(s => s.name))
    assert.deepEqual(parts.flat().sort(), picked.map(s => s.name).sort(), `${total} 片合起來剛好是全部`)
    assert.equal(new Set(parts.flat()).size, picked.length, `${total} 片彼此不重疊`)
    assert.ok(Math.max(...parts.map(p => p.length)) - Math.min(...parts.map(p => p.length)) <= 1, '各片份量平均')
  }
  assert.equal(shardScenarios(picked, null), picked)
  const o = parseShotArgs(['--base', 'a', '--new', 'b', '--page', 'list', '--shard', '2/6', '--pixel-tolerance', '0'])
  assert.deepEqual([o.page, o.shard, o.pixelTolerance], ['list', { index: 2, total: 6 }, 0])
  for (const bad of ['0/4', '5/4', '2', 'a/b', '1/0']) assert.throws(() => parseShard(bad), /--shard/, bad)
})

test('#4306 --page list --max-width 500：只挑清單頁寬度 500 以下的窄版；6 片都分得到、三套外觀都在；壞值有清楚的錯', () => {
  const narrow = shotScenarios(SCENARIOS, [], { page: 'list', maxWidth: 500 })
  const list = shotScenarios(SCENARIOS, [], { page: 'list' })
  assert.ok(narrow.length >= 60, `窄版情境 ${narrow.length} 個，太少`)
  assert.ok(narrow.every(s => pageOf(s) === 'list' && scenarioWidth(s) <= 500), '只能有清單頁、寬度 500 以下')
  assert.deepEqual(narrow.map(s => s.name), list.filter(s => scenarioWidth(s) <= 500).map(s => s.name), '清單頁寬度 500 以下的一個都不能漏')
  assert.ok(narrow.some(s => scenarioWidth(s) === 500) && narrow.some(s => scenarioWidth(s) === 360), '500 本身要算進來，360 也要有')
  assert.ok(list.some(s => scenarioWidth(s) > 500) && !narrow.some(s => scenarioWidth(s) > 500), '寬度上限真的有篩')
  for (const skin of ['aero', 'modern', 'line']) assert.ok(narrow.some(s => (s.state?.skin ?? 'aero') === skin), `窄版要涵蓋外觀 ${skin}`)
  const phoneShots = narrow.filter(s => s.phone === true).map(s => s.name)
  for (const n of ['m-set-look-aero', 'm-set-look-modern', 'm-set-look-line']) assert.ok(phoneShots.includes(n) && !(n in UNSTABLE_SCENARIOS), `${n} 不在排除表，手機設定頁要在手機畫面比對裡`)
  const parts = Array.from({ length: 6 }, (_, i) => shardScenarios(narrow, { index: i + 1, total: 6 }))
  assert.ok(parts.every(p => p.length >= 6), `6 片每片都要有情境：${parts.map(p => p.length).join('、')}`)
  assert.deepEqual(shotScenarios(SCENARIOS, [], { page: 'list', maxWidth: 0 }), list, 'maxWidth 0＝不限寬度')
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b']).maxWidth, 0)
  assert.equal(parseShotArgs(['--base', 'a', '--new', 'b', '--page', 'list', '--max-width', '500']).maxWidth, 500)
  for (const bad of ['0', '-1', 'x', '']) assert.throws(() => parseShotArgs(['--base', 'a', '--new', 'b', '--max-width', bad]), /--max-width/, bad)
})

test('#3251 容許值 0：差一個像素就判不過（--pixel-tolerance 0），預設 0.1% 仍然放行', () => {
  const a = solid(40, 40, [255, 255, 255, 255]), b = solid(40, 40, [255, 255, 255, 255])
  b.data.set([0, 0, 0, 255], 0)
  const row = { structDiff: 0, pixel: compareImages(a, b, { colorTolerance: 0 }) }
  assert.equal(row.pixel.ratio > 0 && row.pixel.ratio < DEFAULT_PIXEL_TOLERANCE, true)
  assert.equal(rowStatus(row, { pixelTolerance: 0 }), 'diff')
  assert.equal(rowStatus(row), 'ok')
  assert.equal(strictFailed({ rows: [row], cjk: { ok: true }, opts: { pixelTolerance: 0 } }), true)
})

test('#4306 比對主程式真的把 --max-width 傳給挑選：一般路徑與 --exact 路徑都只剩寬度 500 以下，--list 不開瀏覽器就數得出來', () => {
  const script = fileURLToPath(new URL('../smoke/shots/ui-shots.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [script, '--list', ...args], { encoding: 'utf8' })
  const rows = r => r.stdout.split('\n').filter(l => l.includes('\t')).map(l => l.split('\t'))
  const narrow = run('--page', 'list', '--max-width', '500')
  assert.equal(narrow.status, 0, narrow.stderr)
  const want = shotScenarios(SCENARIOS, [], { page: 'list', maxWidth: 500 }).map(s => s.name)
  assert.ok(want.length > 0 && want.length < shotScenarios(SCENARIOS, [], { page: 'list' }).length)
  assert.deepEqual(rows(narrow).map(([name]) => name), want)
  assert.ok(rows(narrow).every(([, , w]) => Number(w) <= 500), narrow.stdout)
  const wide = shotScenarios(SCENARIOS, [], { page: 'list' }).find(s => scenarioWidth(s) > 500).name
  const exactWide = run('--page', 'list', '--max-width', '500', '--exact', wide)
  assert.equal(exactWide.status, 2, exactWide.stdout)
  assert.match(exactWide.stderr, /沒有對到任何情境/)
  const exactNarrow = run('--page', 'list', '--max-width', '500', '--exact', want[0])
  assert.equal(exactNarrow.status, 0, exactNarrow.stderr)
  assert.deepEqual(rows(exactNarrow).map(([name]) => name), [want[0]])
  const onlyWidth = run('--max-width', '500')
  assert.equal(onlyWidth.status, 0, onlyWidth.stderr)
  assert.doesNotMatch(onlyWidth.stdout, /缺：/)
})
