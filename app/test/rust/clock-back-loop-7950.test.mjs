import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rustProd } from '../helpers/rust-source-scan.mjs'

const src = rustProd(fs.readFileSync(new URL('../../src-tauri/src/bridge/mod/start_run.rs', import.meta.url), 'utf8'))

test('收信迴圈每一輪先看時間有沒有往回跳，再做這一輪（#7950）', () => {
  const tick = src.slice(src.indexOf('_ = tick.tick() =>'))
  assert.match(tick, /^_ = tick\.tick\(\) => \{\s*if let Some\(ms\) = clock\.back_by\([^;]*\) \{ core\.clock_back\(ms, now\(\)\); \}\s*core\.tick\(now\(\)\)\.await;/)
})
