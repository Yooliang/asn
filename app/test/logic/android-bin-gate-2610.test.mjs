import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = p => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n')

const BINS = [
  ['app/src-tauri/src/bin/asn-cli.rs', 'cli'],
  ['app/src-tauri/src/bin/asn-askpass.rs', 'askpass'],
  ['app/src-tauri/src/bin/asn_bridge.rs', 'headless'],
]

test('#2610 命令列程式只在電腦版編：Android 目標不加 --lib 也編得過', () => {
  const lib = read('app/src-tauri/src/lib.rs')
  for (const [file, mod] of BINS) {
    assert.match(lib, new RegExp(`#\\[cfg\\(desktop\\)\\]\\npub mod ${mod};`), `${mod} 模組只在 desktop 編，前提變了要重看這支守門`)
    const src = read(file)
    assert.match(src, new RegExp(`#\\[cfg\\(desktop\\)\\]\\nfn main\\(\\) \\{[\\s\\S]*?asn_lib::${mod}::`), `${file} 的 main 要擋在 cfg(desktop) 後面`)
    assert.match(src, /^asn_lib::desktop_only_empty_main!\(\);$/m, `${file} 非 desktop 要走共用的空 main，不然手機目標找不到入口`)
  }
  const macros = read('app/src-tauri/src/cell_macros.rs')
  assert.match(macros, /#\[macro_export\]\nmacro_rules! desktop_only_empty_main \{\n {4}\(\) => \{\n {8}#\[cfg\(not\(desktop\)\)\]\n {8}fn main\(\) \{\}/, '共用的空 main 只在 cell_macros 定義一份、擋在非 desktop')
  const main = read('app/src-tauri/src/main.rs')
  assert.match(main, / {4}#\[cfg\(desktop\)\]\n {4}if asn_lib::cli::is_subcommand\(&args\) \{\n {8}std::process::exit\(asn_lib::cli::run_attached\(&args\)\);\n {4}\}/, 'asn 本體呼叫 cli 的那段要擋在 cfg(desktop) 後面，gui 在安卓版也開著、required-features 擋不住')
  assert.equal(main.match(/asn_lib::cli::/g).length, 2, 'asn 本體的 cli 呼叫只有擋住的那兩處，多一處就是沒擋')
  assert.match(main, /^ {4}asn_lib::run\(\)$/m, 'asn 本體的 run() 手機電腦都要跑，不能被擋掉')
})
