import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'

const DIR = new URL('../../../.github/workflows/', import.meta.url)
const PICKED = ['跑 Windows 才有的測試', 'Linux 真的下載取得 WezTerm']

const rustSteps = src => Object.values(loadWorkflow(src).wf.jobs).flatMap(stepsOf).filter(s => /cargo test\b|\btest:rust\b/.test(String(s.run ?? '')))
const missing = src => rustSteps(src)
  .filter(s => !/--test-threads=1\b/.test(s.run) && !PICKED.some(p => String(s.name).startsWith(p)) && String(s.env?.RUST_TEST_THREADS) !== '16')
  .map(s => s.name ?? s.run)
const flows = fs.readdirSync(DIR).filter(f => /\.ya?ml$/.test(f) && f !== 'wezterm-build.yml').map(f => [f, fs.readFileSync(new URL(f, DIR), 'utf8').replace(/\r\n/g, '\n')])

test('#9304 整套 Rust 測試多半在等，不在算：每個跑整套的步驟都要開 16 條執行緒', () => {
  assert.deepEqual(flows.flatMap(([f, src]) => missing(src).map(name => `${f}：${name}`)), [])
  assert.ok(flows.flatMap(([, src]) => rustSteps(src)).filter(s => s.env?.RUST_TEST_THREADS).length >= 3)
})

test('#9304 守門本身會紅：拿掉設定、多一個沒設定的步驟', () => {
  const src = flows.find(([f]) => f === 'asn-linux-build.yml')[1]
  assert.deepEqual(missing(src.replaceAll("RUST_TEST_THREADS: '16'", "OTHER: '16'")), ['無畫面跑單元測試', '單元測試（Rust）'])
  for (const run of ['cargo test --locked --lib', 'cargo test --manifest-path app/src-tauri/Cargo.toml', 'npm run -s test:rust']) {
    assert.deepEqual(missing(src.replace('      - name: 無畫面跑單元測試\n', `      - run: ${run}\n\n      - name: 無畫面跑單元測試\n`)), [run])
  }
})
