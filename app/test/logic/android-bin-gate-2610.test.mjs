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
    assert.match(src, /#\[cfg\(not\(desktop\)\)\]\nfn main\(\) \{\}/, `${file} 非 desktop 要有空 main，不然手機目標找不到入口`)
  }
})
