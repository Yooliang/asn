import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const vectors = JSON.parse(read('../../../shared/test-vectors/quota-reset-when.json'))

test('重置時間的字：畫面與桌面小工具讀同一份共用案例', async () => {
  const before = process.env.TZ
  process.env.TZ = vectors.zone
  try {
    const { resetWhen } = await import('../../ui/lib/account/account-quota.mjs')
    for (const c of vectors.cases) assert.equal(resetWhen(c.resets_at, Date.parse(vectors.now)), c.text, c.resets_at)
  } finally {
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
  }
})

test('額度多久算舊、幾成變色：桌面小工具和畫面用同一組數字', async () => {
  const { FIVE_HOUR_STALE_MS, STALE_MS } = await import('../../ui/lib/core/freshness.mjs')
  const { RING_LOW_BELOW, RING_WARN_BELOW } = await import('../../ui/lib/account/quota-ring.mjs')
  const rust = read('../../src-tauri/src/quota/quota_widget.rs')
  const number = name => Function(`return ${new RegExp(`const ${name}: \\w+ = ([^;]+);`).exec(rust)[1]}`)()
  assert.equal(number('FIVE_HOUR_STALE_MS'), FIVE_HOUR_STALE_MS)
  assert.equal(number('STALE_MS'), STALE_MS)
  assert.equal(number('WARN_BELOW'), RING_WARN_BELOW)
  assert.equal(number('LOW_BELOW'), RING_LOW_BELOW)
})
