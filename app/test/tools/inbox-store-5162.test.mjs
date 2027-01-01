import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { namesIn, scanStores } from '../helpers/inbox-store-scan.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const DOC = 'docs/退場清單.md'
const LIST = 'app/test/golden/inbox-store-files.json'
const HEAD = ['存放檔', '記什麼', '用到它的程式', '由誰取代', '負責人', '刪除條件']
const cellsOf = line => line.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
const ticks = cell => [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1])

export function retiringStores(md) {
  const lines = md.split(/\r?\n/), at = lines.findIndex(l => cellsOf(l).join('|') === HEAD.join('|')), rows = []
  if (at < 0) return rows
  for (let i = at + 2; lines[i]?.startsWith('|'); i++) {
    const c = cellsOf(lines[i])
    rows.push({ name: ticks(c[0] ?? '')[0] ?? '', files: ticks(c[2] ?? '').sort(), by: ticks(c[3] ?? ''), full: c.length === HEAD.length && c.every(Boolean) })
  }
  return rows
}

export function checkStores({ fixed, varies }, rows, list, exists = rel => fs.existsSync(path.join(ROOT, rel))) {
  const out = [], bad = (kind, msg) => out.push({ kind, msg })
  const groups = { ledger: list.ledger, mail: list.mail, other: list.other, old: Object.fromEntries(rows.map(r => [r.name, '退場中'])) }
  const homes = name => Object.keys(groups).filter(g => Object.hasOwn(groups[g], name))
  for (const [name, files] of fixed) {
    if (homes(name).length) continue
    bad('unknown', `沒登記的存放檔 ${name}（${files.join('、')}）：是收信存放的，改走帳本區，不要自己開檔；不是的，登記到 ${LIST} 並寫用途`)
  }
  for (const g of Object.keys(groups)) for (const [name, entry] of Object.entries(groups[g])) {
    const use = entry?.use ?? (typeof entry === 'string' ? entry : '')
    if (!fixed.has(name)) bad('gone', `${name} 已經沒有程式在用：${g === 'old' ? `從 ${DOC} 的「舊的收信存放格式」拿掉` : `從 ${LIST} 拿掉`}`)
    if (homes(name).length > 1) bad('twice', `${name} 重複登記`)
    if (!String(use).trim()) bad('no-use', `${name} 沒寫用途`)
  }
  for (const [name, { files }] of Object.entries({ ...list.ledger, ...list.mail })) {
    const now = fixed.get(name) ?? []
    for (const f of now) if (!files.includes(f)) bad('spread', `${f} 用到 ${name}，沒登記過：收信走帳本區的接口，不要自己開這個檔；真的要用就登記到 ${LIST}`)
    for (const f of files) if (!now.includes(f)) bad('row-old', `${LIST} 寫 ${f} 用到 ${name}，但已經沒有了：拿掉`)
  }
  for (const r of rows) {
    const now = fixed.get(r.name) ?? []
    for (const f of now) if (!r.files.includes(f)) bad('spread', `${f} 用到退場中的 ${r.name}：新的收信走帳本區；真的只是搬家，就改 ${DOC} 那一列`)
    for (const f of r.files) if (!now.includes(f)) bad('row-old', `${DOC} 寫 ${f} 用到 ${r.name}，但已經沒有了：從那一列拿掉`)
    if (!r.full || !r.by.length || !r.by.every(exists)) bad('row-shape', `${DOC} 的 ${r.name} 那一列要六欄都填，由誰取代要是真的路徑`)
  }
  for (const [file, names] of varies) {
    const known = list.varies[file]?.names ?? []
    for (const n of names) if (!known.includes(n)) bad('unknown', `${file} 有沒登記的存放檔寫法 ${n}：是收信存放的，改走帳本區；不是的，登記到 ${LIST} 的 varies 並寫用途`)
  }
  for (const [file, { names, use }] of Object.entries(list.varies)) {
    for (const n of names) if (!(varies.get(file) ?? []).includes(n)) bad('gone', `${file} 已經沒有 ${n}：從 ${LIST} 的 varies 拿掉`)
    if (!String(use ?? '').trim()) bad('no-use', `${file} 沒寫用途`)
  }
  return out
}

const real = { scan: scanStores(ROOT), rows: retiringStores(read(DOC)), list: JSON.parse(read(LIST)) }
const kinds = (change = {}) => { const s = { ...real, ...change }; return checkStores(s.scan, s.rows, s.list).map(e => e.kind) }
const plus = (map, key, value) => new Map([...map, [key, [...(map.get(key) ?? []), value].sort()]])

test('#5162 收信存放只有帳本區一份：沒登記的存放檔會紅，退場中的只准原來那幾支用', () => {
  assert.ok(real.scan.fixed.size >= 50 && real.scan.varies.size >= 20, '掃到的太少，掃描的資料夾可能搬家了')
  for (const f of ['app/src-tauri/src/inbox_mode.rs', 'plugins/cloud-agent/node/lib.mjs', 'plugins/muse/poll.py']) assert.ok(real.scan.fixed.get('inbox.jsonl')?.includes(f), f)
  assert.deepEqual(real.rows.map(r => r.name), ['inbox.jsonl', 'done.jsonl', 'processing/', 'rooms.json', 'rooms-cursor.json'])
  assert.deepEqual(checkStores(real.scan, real.rows, real.list).map(e => e.msg), [])
})

test('#5162 還原驗證：新外掛自己開一個信箱檔、照編號一封一檔、舊格式多一支在用，都會紅', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-store-'))
  try {
    const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
    put('plugins/newbot/recv.py', 'BOX = os.path.join(HOME, "mails.jsonl")\nOLD = f"{HOME}/state/inbox.jsonl"\n')
    put('plugins/newbot/one.ts', 'write(join(dir, `${key(room, seq)}.json`), body)\nget("https://x.test/version.json")\nneed("package.json")\n')
    put('plugins/newbot/two.mjs', "add(cfg.inbox, m)\nadd(cfg.done, m)\nsave(cfg.rooms)\nmark(path.join(home, 'processing'))\n")
    for (const ext of ['cjs', 'js', 'mts', 'sh', 'ps1', 'go']) put(`plugins/exts/recv.${ext}`, `"by-${ext}.json"\n`)
    for (const dir of ['agent_setup', 'cli', 'device', 'inbox_mode', 'mailroom', 'partner', 'relay', 'vendors/newai']) put(`app/src-tauri/src/${dir}/zz.rs`, `const T: &str = "in-${dir.split('/')[0]}.json";\n`)
    put('plugins/newbot/test/recv.py', 'X = "only-test.json"\n')
    put('app/src-tauri/src/bridge/newbox.rs', 'fn f() { w("new-box.jsonl"); d.join(crate::inbox_mode::INBOX_FILE); Cursors::load(d); w("pending.json") } // "said.json"\n#[cfg(test)]\nmod probe;\n#[cfg(test)]\nmod tests { const T: &str = "in-test.json"; }\n')
    put('app/src-tauri/src/bridge/newbox/probe.rs', 'const T: &str = "probe-only.json";\n')
    put('app/src-tauri/src/bridge/newbox/probe/deep.rs', 'const T: &str = "deep-only.json";\n')
    put('app/src-tauri/src/mailroom/invite_link.rs', 'pub const INBOX_FILE: &str = "invite-inbox.txt";\nfn f() { d.join(INBOX_FILE) }\n')
    const all = scanStores(root), extra = [...all.fixed.keys()].filter(n => /^(by|in)-/.test(n)).sort()
    assert.deepEqual(extra, ['by-cjs.json', 'by-go.json', 'by-js.json', 'by-mts.json', 'by-ps1.json', 'by-sh.json', 'in-agent_setup.json', 'in-cli.json', 'in-device.json', 'in-inbox_mode.json', 'in-mailroom.json', 'in-partner.json', 'in-relay.json', 'in-vendors.json'])
    const got = { ...all, fixed: new Map([...all.fixed].filter(([n]) => !extra.includes(n))) }, rs = 'app/src-tauri/src/bridge/newbox.rs', two = 'plugins/newbot/two.mjs'
    assert.deepEqual(Object.fromEntries(got.fixed), { 'mails.jsonl': ['plugins/newbot/recv.py'], 'inbox.jsonl': [rs, 'plugins/newbot/recv.py', two], 'done.jsonl': [two], 'rooms.json': [two], 'processing/': [two], 'new-box.jsonl': [rs], 'pending.json': [rs], 'rooms-cursor.json': [rs] })
    assert.deepEqual([...got.varies], [['plugins/newbot/one.ts', ['${key(room, seq)}.json']]])
    const errors = checkStores(got, real.rows, real.list)
    const said = (kind, ...words) => assert.ok(errors.some(e => e.kind === kind && words.every(w => e.msg.includes(w))), words.join('、'))
    for (const word of ['mails.jsonl', 'new-box.jsonl', '${key(room, seq)}.json']) said('unknown', word)
    for (const name of ['inbox.jsonl', 'done.jsonl', 'rooms.json', 'processing/']) said('spread', two, name)
    for (const name of ['inbox.jsonl', 'rooms-cursor.json', 'pending.json']) said('spread', rs, name)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('#5162 還原驗證：登記表過期、重複、沒寫用途，退場那一列漏填，都會紅', () => {
  const { scan, rows, list } = real
  assert.ok(kinds({ scan: { ...scan, fixed: plus(scan.fixed, 'inbox.jsonl', 'plugins/pi/inbox.mjs') } }).includes('spread'))
  assert.ok(kinds({ scan: { ...scan, fixed: plus(scan.fixed, 'state.json', 'plugins/pi/inbox.mjs') } }).includes('spread'))
  assert.ok(kinds({ scan: { ...scan, fixed: new Map([...scan.fixed].filter(([n]) => n !== 'rooms-cursor.json')) } }).includes('gone'))
  assert.ok(kinds({ rows: rows.filter(r => r.name !== 'done.jsonl') }).includes('unknown'))
  assert.ok(kinds({ rows: rows.map(r => ({ ...r, files: [...r.files, 'plugins/pi/inbox.mjs'] })) }).includes('row-old'))
  assert.ok(kinds({ rows: rows.map(r => ({ ...r, by: ['plugins/沒有這支.py'] })) }).includes('row-shape'))
  assert.ok(kinds({ list: { ...list, other: { ...list.other, 'inbox.jsonl': '別的' } } }).includes('twice'))
  assert.ok(kinds({ list: { ...list, mail: { ...list.mail, 'pending.json': { ...list.mail['pending.json'], use: ' ' } } } }).includes('no-use'))
  assert.ok(kinds({ list: { ...list, varies: {} } }).includes('unknown'))
  assert.deepEqual(retiringStores(read(DOC).replace('| 存放檔 |', '| 檔 |')), [])
  assert.deepEqual(namesIn('a("x.json", \'y.jsonl\', `z.json`, "x.json", "../../shared/v.json", "說明 a.json", "a.jsonx")'), ['x.json', 'y.jsonl', 'z.json'])
  assert.deepEqual(namesIn('"../inbox.jsonl" `${a ? b : c}.json` "asn\\\\in.jsonl" `${HOME}/state/${a/b}.json`'), ['inbox.jsonl', '${a ? b : c}.json', 'in.jsonl', '${a/b}.json'])
})

const ROOM = 'app/src-tauri/src/mailroom'
const BRIDGE = 'app/src-tauri/src/bridge'
const RULES = ['limits', 'cases', 'stories']
const IMPLS = [
  [`${ROOM}/inbox_ledger.rs`, 'inbox-ledger.json', RULES, `${ROOM}/inbox_ledger_tests.rs`],
  ['app/ui/lib/link/inbox-ledger.mjs', 'inbox-ledger.json', RULES, 'app/test/ui/inbox-ledger-5162.test.mjs'],
  ['plugins/muse/ledger_rules.py', 'inbox-ledger.json', RULES, 'plugins/muse/test/test_ledger_rules.py'],
  [`${ROOM}/ledger_pace.rs`, 'inbox-ledger.json', ['pace'], `${ROOM}/ledger_undone_tests.rs`],
  [`${ROOM}/room_cursor.rs`, 'room-cursor.json', ['limits', 'cases', 'bad'], `${ROOM}/room_cursor_tests.rs`],
  ['app/ui/lib/link/room-cursor.mjs', 'room-cursor.json', ['limits', 'cases', 'bad'], 'app/test/ui/room-cursor-6869.test.mjs'],
  ['plugins/muse/ledger_rules.py', 'room-cursor.json', ['limits', 'cases', 'bad'], 'plugins/muse/test/test_ledger_rules.py'],
  [`${ROOM}/ledger_files.rs`, 'ledger-files.json', ['cases'], `${ROOM}/ledger_mailbox_tests.rs`],
  ['plugins/cloud-agent/node/ledger-files.mjs', 'ledger-files.json', ['cases'], 'plugins/cloud-agent/test/ledger-files-5162.test.mjs'],
  ['plugins/muse/ledger_files.py', 'ledger-files.json', ['cases'], 'plugins/muse/test/test_ledger_files.py'],
  ['app/src-tauri/src/vendors/pi/pi_letters.rs', 'letter-report.json', ['pi'], 'app/src-tauri/src/vendors/pi/pi_letters.rs'],
  ['plugins/pi/letters.mjs', 'letter-report.json', ['pi'], 'plugins/pi/test/letters.test.mjs'],
  [`${BRIDGE}/roster/mod_gate.rs`, 'letter-report.json', ['claude'], `${BRIDGE}/roster/mod_gate.rs`],
  ['plugins/claude-mod/hooks/letters.ts', 'letter-report.json', ['claude'], 'app/test/tools/letter-report-5162.test.mjs'],
]
const LOOKS_LIKE_ONE = /(^|\/)(inbox[-_]?ledger|ledger[-_]?(rules|files|pace)|room[-_]cursor|(pi_)?letters)\.[a-z]+$/i
const NOT_SAMPLES = new Set(['version', 'note'])
const PLACES = ['app/ui/lib', 'app/src-tauri/src', 'plugins', 'supabase/functions']
const walk = rel => fs.readdirSync(path.join(ROOT, rel), { withFileTypes: true }).flatMap(e => (e.isDirectory() ? (/^(node_modules|tests?|target)$/.test(e.name) ? [] : walk(`${rel}/${e.name}`)) : [`${rel}/${e.name}`]))

export function takes(text, key) {
  const names = [...text.matchAll(/(?:const|let)\s+(\w+)\s*=\s*JSON\.parse/g)].map(m => m[1])
  return [`\\[["']${key}["']\\]`, `\\{[^}\\n]*\\b${key}\\b[^}\\n]*\\}\\s*=\\s*JSON\\.parse`, ...names.map(n => `\\b${n}\\.${key}\\b`)].some(p => new RegExp(p).test(text))
}

export function checkVectors(found, impls, text) {
  const out = found.filter(f => !impls.some(([impl]) => impl === f)).map(f => `${f} 像是帳本規則的另一份實作，還沒吃共用測試資料：在 shared/test-vectors/ 找對應的那份接上，再登記到 IMPLS`)
  for (const [impl, vector, keys, by] of impls) {
    const t = text(by)
    if (!t.includes(vector)) out.push(`${by} 沒有讀 ${vector}，${impl} 就沒有人比對`)
    for (const k of keys) if (!takes(t, k)) out.push(`${by} 沒有用到 ${vector} 的 ${k}`)
  }
  for (const vector of new Set(impls.map(i => i[1]))) {
    const used = new Set(impls.filter(i => i[1] === vector).flatMap(i => i[2]))
    for (const k of Object.keys(JSON.parse(text(`shared/test-vectors/${vector}`)))) if (!used.has(k) && !NOT_SAMPLES.has(k)) out.push(`${vector} 多了 ${k}，沒有哪一種語言登記要比對`)
  }
  return out
}

test('#5162 帳本規則的每一份實作都吃同一份測試資料：多一種語言、漏讀一份、漏比一段都會紅', () => {
  const found = PLACES.flatMap(walk).filter(f => LOOKS_LIKE_ONE.test(f))
  assert.ok(found.length >= 12, found.join('、'))
  assert.deepEqual(checkVectors(found, IMPLS, read), [])
  const swap = (file, from, to) => rel => (rel === file ? read(rel).replaceAll(from, to) : read(rel))
  assert.match(checkVectors([...found, 'plugins/newbot/ledger_rules.go'], IMPLS, read).join(), /newbot.*還沒吃共用測試資料/)
  for (const [impl, vector, keys, by] of IMPLS) {
    assert.ok(fs.existsSync(path.join(ROOT, impl)), impl)
    assert.match(checkVectors(found, IMPLS, swap(by, vector, 'x.json')).join(), /沒有讀/, `${by} 不讀 ${vector}`)
    for (const k of keys) assert.match(checkVectors(found, IMPLS, swap(by, k, 'zz')).join(), new RegExp(`沒有用到 ${vector} 的 ${k}`), `${by} 不比 ${k}`)
  }
  assert.match(checkVectors(found, IMPLS, rel => (rel.endsWith('ledger-files.json') ? '{"cases":[],"more":[]}' : read(rel))).join(), /多了 more/)
  assert.deepEqual([takes('pi.ids()\nconst { claude: v } = JSON.parse(x)', 'pi'), takes('const { pi: v } = JSON.parse(x)', 'pi'), takes("'/.claude-plugin/'", 'claude')], [false, true, false])
})
