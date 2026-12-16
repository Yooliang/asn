import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { SCENARIOS } from '../smoke/smoke-lib.mjs'
import { baseSettingKeys, isNewSettingPage, loadIntended, mountFailure, parseIntended, setPageProblem } from '../smoke/shots/ui-shots-intended.mjs'
import { formatReport, rowStatus, sampleScenarios, shotScenarios, strictFailed } from '../smoke/shots/ui-shots-lib.mjs'

const KNOWN = new Set(['m-a', 'm-b'])
const doc = (scenarios, reason = '切換列顯示回來') => JSON.stringify({ reason, scenarios })
const SAME = { structDiff: 0, pixel: { ratio: 0 } }
const CHANGED = { structDiff: 2, pixel: { ratio: 0.1 } }

function tree(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-intended-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const dir = path.join(root, 'test', 'golden', 'shots-intended')
  fs.mkdirSync(path.join(root, 'ui'))
  if (files) {
    fs.mkdirSync(dir, { recursive: true })
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text)
  }
  return path.join(root, 'ui')
}

test('#3299 只認這張 PR 新增的清單檔：基準版已經有的不算，內容改了也不算', t => {
  const base = tree(t, { '100.json': doc(['m-a']) })
  const added = loadIntended(base, tree(t, { '100.json': doc(['m-a', 'm-b']), '200.json': doc(['m-b']) }), KNOWN)
  assert.deepEqual([...added.names.keys()], ['m-b'])
  assert.equal(added.names.get('m-b').file, '200.json')
  assert.equal(loadIntended(base, base, KNOWN).names.size, 0, '併進去之後自動失效')
  assert.deepEqual([...loadIntended(tree(t), base, KNOWN).names.keys()], ['m-a'], '基準版還沒有這個資料夾')
  assert.equal(loadIntended(base, tree(t), KNOWN).names.size, 0)
})

test('#3299 清單寫壞（不是 JSON、缺原因、空清單、片段或不存在的情境）記成問題、不放行', () => {
  const bad = [['壞.json', '{'], ['缺原因.json', doc(['m-a'], ' ')], ['空.json', doc([])], ['片段.json', doc(['m-'])], ['萬用.json', doc(['*'])]]
  const r = parseIntended(bad.map(([file, text]) => ({ file, text })), KNOWN)
  assert.equal(r.names.size, 0)
  assert.equal(r.problems.length, bad.length)
  assert.equal(strictFailed({ rows: [{ name: 'm-a', ...SAME }], cjk: { ok: true }, intended: r }), true)
})

test('#3299 只放行指名情境的差異：掛不上、空白頁、沒指名的照樣紅；指名了卻沒差異也紅', () => {
  const listed = { name: 'm-a', intended: '200.json' }
  const strict = row => strictFailed({ rows: [row], cjk: { ok: true }, opts: { pixelTolerance: 0 } })
  assert.equal(rowStatus({ ...listed, ...CHANGED }), 'intended')
  assert.equal(strict({ ...listed, ...CHANGED }), false)
  assert.equal(strict({ name: 'm-b', ...CHANGED }), true)
  assert.equal(rowStatus({ ...listed, ...SAME }), 'unused')
  assert.equal(strict({ ...listed, ...SAME }), true)
  assert.equal(rowStatus({ ...listed, ...CHANGED, error: '沒有掛上' }), 'error')
  assert.equal(rowStatus({ ...listed, ...CHANGED, blank: true }), 'blank')
})

test('#3299 報告列出故意的差異與原因；有沒指名的差異時寫明怎麼指名', () => {
  const intended = parseIntended([{ file: '200.json', text: doc(['m-a']) }], KNOWN)
  const cjk = { ok: true, why: 'x' }
  const allowed = formatReport({ rows: [{ name: 'm-a', intended: '200.json', ...CHANGED }], cjk, intended })
  assert.match(allowed, /故意的差異（已指名、放行）1 個：m-a（200\.json：切換列顯示回來）/)
  assert.match(allowed, /有差異或錯誤 0 個/)
  assert.ok(!allowed.includes('故意改畫面的話'))
  const other = formatReport({ rows: [{ name: 'm-b', ...CHANGED }], cjk, intended })
  assert.match(other, /故意改畫面的話：新增 `app\/test\/golden\/shots-intended\/<單號>\.json`/)
  assert.match(formatReport({ rows: [], intended: parseIntended([{ file: '壞.json', text: '{' }], KNOWN) }), /清單有問題：\*\* 壞\.json/)
})

test('#3299 比對工具把清單接進每一列、報告與嚴格判定', () => {
  const tool = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(tool, /const intended = opts\.base && opts\.new \? loadIntended\(baseUi, newUi, /)
  assert.match(tool, /sampleScenarios\(scenarios, opts\.limit, intended\.names\.keys\(\)\)/)
  assert.match(tool, /intended: intended\.names\.get\(sc\.name\)\?\.file/)
  assert.match(tool, /formatReport\(\{ rows, meta, cjk, coverageMissing: cov\.missing, opts, intended \}\)/)
  assert.match(tool, /strictFailed\(\{ rows, cjk, opts, intended, /)
})

const setSc = (key, mode = 'phone') => ({ probe: { setPage: true, mode, key } })

test('#4080 基準版沒有那一類設定：基準畫不出來不算錯；基準有那一類、讀不到清單、新版畫不出來照舊算錯', () => {
  const keys = { desk: ['me', 'voice'], phone: ['me'] }
  assert.equal(isNewSettingPage(setSc('voice'), keys), true)
  assert.equal(setPageProblem(setSc('voice'), '找不到那一列', true), '')
  assert.equal(isNewSettingPage(setSc('voice', 'desk'), keys), false, '電腦版和手機各看各的清單')
  assert.equal(isNewSettingPage(setSc('me'), keys), false)
  for (const none of [null, {}, { phone: [] }]) assert.equal(isNewSettingPage(setSc('voice'), none), false)
  assert.equal(isNewSettingPage({ probe: { key: 'voice', mode: 'phone' } }, keys), false, '不是設定頁情境')
  assert.match(setPageProblem(setSc('me'), '找不到那一列', false), /設定頁沒有畫出來（找不到那一列）/)
  assert.equal(setPageProblem(setSc('me'), '', false), '')
})

test('#4568 基準版有一類被併進這一頁：基準畫不出併進來的字不算錯；併完之後的基準照舊算錯', () => {
  const before = { desk: ['me', 'notify', 'voice'], phone: ['me', 'notify', 'voice'] }
  assert.equal(isNewSettingPage(setSc('notify'), before), true)
  assert.equal(isNewSettingPage(setSc('notify', 'desk'), before), true)
  assert.equal(isNewSettingPage(setSc('me'), before), false)
  const after = { desk: ['me', 'notify'], phone: ['me', 'notify'] }
  assert.equal(isNewSettingPage(setSc('notify'), after), false)
  assert.match(setPageProblem(setSc('notify'), '頁上少了字', false), /設定頁沒有畫出來/)
})

test('#4080 分類清單讀的是指定那一份 ui；讀不到回 null', async t => {
  const ui = tree(t)
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(ui, rel)), { recursive: true }); fs.writeFileSync(path.join(ui, rel), text) }
  put('lib/settings/settings-cats.mjs', "export const SETTING_CATS = [{ key: 'me' }, { key: 'old' }]\n")
  put('lib/roster/narrow-settings.mjs', "export const narrowSettingKeys = () => ['me']\n")
  assert.deepEqual(await baseSettingKeys(ui), { desk: ['me', 'old'], phone: ['me'] })
  const real = await baseSettingKeys(fileURLToPath(new URL('../../ui', import.meta.url)))
  assert.ok(real.phone.includes('look') && real.desk.includes('look'))
  assert.equal(await baseSettingKeys(tree(t)), null)
})

test('#4080 比對工具只有基準那一邊放過新分類，新版那一邊照舊', () => {
  const tool = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(tool, /const baseKeys = await baseSettingKeys\(baseUi\)/)
  assert.match(tool, /runShot\(cdp, sc, bases\[0\], \{ wantCjk: !cjk, isNew: isNewSettingPage\(sc, baseKeys\) \}\)/)
  assert.match(tool, /const b = await runShot\(cdp, sc, bases\[1\]\)\r?\n/)
  assert.match(tool, /const problem = setPageProblem\(sc, probeWhy, isNew\)\r?\n\s*if \(problem\) res\.problems\.push\(problem\)/)
})

test('#4568 基準版沒有的設定分類掛不上：基準那次放行照拍，舊分類與新版那次照樣是錯誤', () => {
  const page = key => ({ probe: { setPage: true, mode: 'desk', key } })
  const keys = { desk: ['me', 'notify'], phone: ['me'] }
  const why = '等不到 .panel-h'
  const error = { problem: `沒有掛上：${why}`, probeWhy: '' }
  const added = mountFailure(why, isNewSettingPage(page('notices'), keys))
  assert.equal(added.problem, '')
  assert.match(added.probeWhy, /等不到 \.panel-h/)
  assert.deepEqual(mountFailure(why, isNewSettingPage(page('notify'), keys)), error)
  assert.deepEqual(mountFailure(why), error)
  const tool = fs.readFileSync(new URL('../smoke/shots/ui-shots.mjs', import.meta.url), 'utf8')
  assert.match(tool, /const failed = check\.ok \? null : mountFailure\(check\.why, isNew\)/)
  assert.match(tool, /if \(failed\?\.problem\) \{ res\.problems\.push\(failed\.problem\); return res \}/)
  assert.match(tool, /let probeWhy = failed\?\.probeWhy \?\? ''\r?\n\s*if \(!failed && sc\.probe\)/)
})

test('#3797 --limit 60 抽樣沒抽到的登記情境，工具一律納入比對（窄版 390 三外觀選單）', t => {
  const must = ['list-390-chat-ops-aero', 'list-390-chat-ops-modern', 'list-390-chat-ops-line']
  const base = tree(t)
  const added = tree(t, { '3797.json': doc(must, '選單取消鈕改共用鈕') })
  const script = fileURLToPath(new URL('../smoke/shots/ui-shots.mjs', import.meta.url))
  const r = spawnSync(process.execPath, [script, '--list', '--limit', '60', '--base', base, '--new', added], { encoding: 'utf8' })
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`)
  const listed = r.stdout.split('\n').map(l => l.split('\t')[0]).filter(n => n && !n.startsWith('共 '))
  for (const n of must) assert.ok(listed.includes(n), `登記的 ${n} 要被比對到`)
  const all = shotScenarios(SCENARIOS)
  const keep = new Set([...sampleScenarios(all, 60).map(s => s.name), ...must])
  assert.deepEqual(listed, all.filter(s => keep.has(s.name)).map(s => s.name), '抽到的那批不變，只補上登記的')
})
