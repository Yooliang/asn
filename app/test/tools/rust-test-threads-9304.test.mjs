import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = name => fs.readFileSync(new URL(`../../../.github/workflows/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const steps = src => src.split(/\n(?=      - )/)
const runsWholeSuite = step => /npm run test:rust\b/.test(step) || /cargo test --locked --no-default-features --lib -- "\$\{args\[@\]\}"/.test(step)

test('#9304 整套 Rust 測試多半在等，不在算：每個跑整套的步驟都要開 16 條執行緒', () => {
  const whole = ['asn-linux-build.yml', 'asn-release-linux.yml'].flatMap(f => steps(read(f)).filter(runsWholeSuite).map(s => [f, s]))
  assert.equal(whole.length, 3)
  for (const [file, step] of whole) assert.match(step, /\n        env:\n          RUST_TEST_THREADS: '16'\n/, `${file}：${step.split('\n')[0].trim()}`)
})
