import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isRustTestFile, rustProd } from '../helpers/rust-source-scan.mjs'

const SRC = new URL('../../src-tauri/src/', import.meta.url)
const DOC = fs.readFileSync(new URL('../../../docs/檔案歸屬清單.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const ONLY_TESTS = /(^|\/)(golden|term_live_\w+|term_restart_real|test_tree|test_guard|forward_selftest)\.rs$|(^|\/)(\w+_)?tests?\//
const EXT = '(?:json|jsonl|log|key|bin|pid|pids|lock|txt|md|lua|state|wav|part|work|bak|tmp|zip|toml|sh|cmd|xml|prev|new|old|db|sqlite|csv|html|dat|yml|yaml|ini|conf)'
const FILE_NAME = new RegExp(`^[^\\s"'，。：]*\\.${EXT}(?:\\.[\\w-]+|-)?$`, 'i')

const sources = Object.fromEntries(fs.readdirSync(SRC, { recursive: true }).map(f => f.replaceAll('\\', '/'))
  .filter(f => f.endsWith('.rs') && !isRustTestFile(f.split('/').at(-1)) && !ONLY_TESTS.test(f))
  .map(f => [f, rustProd(fs.readFileSync(new URL(f, SRC), 'utf8').replace(/\r\n/g, '\n'))]))

const named = name => /[\p{L}\d]/u.test(name.replace(/\{[^}]*\}/g, '').replace(new RegExp(`\\.${EXT}.*$`, 'i'), ''))

function fileNames(text) {
  const code = text.replace(/include_(?:str|bytes)!\s*\(\s*(?:concat!\([^)]*\([^)]*\)[^)]*\)|"[^"]*")\s*\)/g, '')
  const found = [...code.matchAll(/"((?:[^"\\\n]|\\.)*)"/g)].map(m => m[1].replaceAll('\\\\', '/').split('/').at(-1)).filter(n => FILE_NAME.test(n) && named(n))
  const settings = [...code.matchAll(/const NAME: &'static str = "([\w-]+)"/g), ...code.matchAll(/\braw_doc!\(\s*\w+, "([\w-]+)"/g), ...code.matchAll(/^\s*\w+Doc, "([\w-]+)", \d/gm)].map(m => `${m[1]}.json`)
  return [...new Set([...found, ...settings])]
}

const plain = name => name.replace(/\{[^}]*\}|<[^>]*>/g, '*')
const listed = new Set([...DOC.matchAll(/`([^`]+)`/g)].flatMap(m => [m[1], m[1].split('/').at(-1)]).map(plain).flatMap(n => [n, n.replace(/^\*/, ''), n.replace(/^\*\./, '')]))
const missing = text => fileNames(text).filter(n => !listed.has(plain(n)))

test('程式裡的每個檔名都寫進檔案歸屬清單', () => {
  const left = Object.entries(sources).flatMap(([f, text]) => missing(text).map(n => `${n}（${f}）`))
  assert.deepEqual(left, [], '在 docs/檔案歸屬清單.md 寫明歸系統還是個人；不是 ASN 存的寫進最後一節')
  assert.ok(Object.values(sources).flatMap(fileNames).length > 150, '真的掃到檔名')
})

test('清單上的每一列都對得到程式裡的寫入處', () => {
  const rows = [...DOC.matchAll(/^\| .*《([^＃》]+)＃([^》]+)》.*$/gm)]
  assert.ok(rows.length > 100)
  assert.deepEqual(rows.filter(([, file, part]) => !sources[file]?.includes(part)).map(([row]) => row), [])
  const names = rows.map(([row]) => row.split('|')[1])
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], '同一個檔只能歸一邊')
})

const ALLOWED = ['paths/home.rs', 'bridge/engines/acp_sensitive/model.rs', 'bridge/engines/acp_sensitive/exempt.rs', 'launch/perm_risk.rs']
const OWN_PATH = /"(?:[^"\n]*[/\\])?\.asn(?:[/\\][^"\n]*)?"|\bhome::(?:NEW_NAME|LEGACY_NAME)\b|\buse [^;]*\bhome::\{?[^;]*\b(?:NEW|LEGACY)_NAME\b/

test('正式程式不准自己組 .asn 路徑', () => {
  const own = Object.entries(sources).filter(([f, text]) => !ALLOWED.includes(f) && f !== 'flags/table.rs' && OWN_PATH.test(text)).map(([f]) => f)
  assert.deepEqual(own, [], '用 relay_home()、work_dir()、plugin_dir() 或 system_item()，見 docs/檔案歸屬清單.md')
  assert.deepEqual(ALLOWED.filter(f => !OWN_PATH.test(sources[f] ?? '')), [], '這些檔不再用到就從名單拿掉')
})

test('故意加一個沒登記的檔、一行自己組的路徑，都抓得到', () => {
  assert.deepEqual(missing('fs::write(dir.join("brand-new.json"), b"")'), ['brand-new.json'])
  assert.deepEqual(missing(`const NAME: &'static str = "brand-new";`), ['brand-new.json'])
  assert.deepEqual(missing('dir.join(format!("extra-{id}.jsonl"))'), ['extra-{id}.jsonl'])
  assert.deepEqual(missing('dir.join("wezterm-terms.json"); include_str!("../x/other.json")'), [])
  for (const line of ['home.join(".asn").join("x")', 'home.join(".asn/x")', 'format!("{}/.asn/x", home)', 'concat!("$HOME", "/.asn")', 'use crate::home::{NEW_NAME, resolve};', 'home_dir().join(crate::home::NEW_NAME)']) assert.match(line, OWN_PATH)
  assert.doesNotMatch('crate::home::plugin_dir(&home).join("status")', OWN_PATH)
})

test('#9041 換人登入時留在原位的名單，跟清單上歸系統、放電腦版資料夾的那幾列一致', () => {
  const place = (part, where) => DOC.split(`\n## ${part}\n`)[1].split('\n## ')[0].split('\n').filter(l => l.split('|')[2]?.trim() === where).map(l => l.split('`')[1].replace(/\/$/, ''))
  const list = sources['paths/own_data.rs'].match(/const SHARED: [^=]*= \[([\s\S]*?)\];/)[1]
  const value = (file, name) => sources[file].match(new RegExp(`const ${name}: &str = "([^"]+)"`))[1]
  const stay = [...list.matchAll(/"([^"]+)"|(\w+)::([A-Z_]+)|\b([A-Z]+)\b/g)].map(([, text, mod, name, here]) => text ?? (mod ? value({ datadir: 'paths/datadir.rs', secret_file: 'device/secret_file.rs' }[mod], name) : value('paths/own_data.rs', here)))
  const kept = name => stay.some(s => name.startsWith(s))
  const system = place('歸系統', '電腦版資料夾'), own = place('歸個人', '電腦版個人資料夾')
  assert.ok(system.length > 10 && own.length > 25, `${system.length} ${own.length}`)
  assert.deepEqual(system.filter(n => !kept(n)), [], '歸系統的要加進 own_data.rs 的 SHARED，不然會被搬走')
  assert.deepEqual(own.filter(kept), [], '歸個人的不能留在原位')
  assert.deepEqual(stay.filter(s => !system.some(n => n.startsWith(s))), [], '名單上的都寫在清單裡')
  assert.deepEqual(place('歸個人', '電腦版資料夾'), [])
})

const OWN_ITEM = /\b(?:relay_home|primary)\b(?:\(\))?\)?\s*\.join\("(?:ledger|handoff|inbox|pi-first|agents\.json|launcher\.json)"\)|\b(?:Ledger|LedgerRooms|Accounts|TipTexts|ScreenBook)::at\(\s*&(?:[\w.]|::)*(?:relay_home|primary)\b|\binbox_dir\(\s*&(?:[\w.]|::)*(?:relay_home|primary)\b|\bsystem_item\([^;]*"(?:handoff|ledger|inbox)"/
const OLD_COPY = 'accounts/account/account_switch.rs'

test('個人的帳本、往來記錄、收件匣和手寫設定，不准直接拿系統資料夾組路徑', () => {
  const own = Object.entries(sources).filter(([, text]) => OWN_ITEM.test(text)).map(([f]) => f)
  assert.deepEqual(own, [OLD_COPY], `用 paths/person.rs 的 place()、here()，見 docs/檔案歸屬清單.md；${OLD_COPY} 是清搬家前留在舊位置的那份`)
  for (const line of ['identity::relay_home().join("agents.json")', 'Ledger::at(&env.relay_home)', 'TipTexts::at(&crate::identity::relay_home())', 'inbox_dir(&env.relay_home)', 'relay_home.join("inbox")', 'crate::home::system_item(&home, "handoff")']) assert.match(line, OWN_ITEM)
  for (const line of ['crate::person::here("agents.json")', 'Ledger::at(&env.person_home("ledger"))', 'relay_home().join("setup")', 'self_windows::dir_in(&env.relay_home)']) assert.doesNotMatch(line, OWN_ITEM)
})
