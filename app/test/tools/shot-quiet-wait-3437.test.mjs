import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { quietSource, waitQuiet, SHOT_QUIET_MS, SHOT_QUIET_CAP_MS } from '../smoke/lib/scenario-page.mjs'

const read = rel => fs.readFileSync(new URL(rel, import.meta.url), 'utf8')

const runQuiet = async (mutateEveryMs, stableMs, capMs) => {
  let n = 0
  const doc = { documentElement: { get outerHTML() { return `<html>${n}</html>` } }, getAnimations: () => [] }
  const timer = mutateEveryMs ? setInterval(() => { n++ }, mutateEveryMs) : null
  const t0 = performance.now()
  try {
    const fn = new Function('document', 'scrollX', 'scrollY', `return ${quietSource(stableMs, capMs)}`)
    const ok = await fn(doc, 0, 0)
    return { ok, ms: performance.now() - t0 }
  } finally { if (timer) clearInterval(timer) }
}

test('#3437 掛上後的固定等 1 秒改成等畫面安靜：ui-shots.mjs 不再有 sleep(1000)，改用 waitQuiet', () => {
  const src = read('../smoke/shots/ui-shots.mjs')
  assert.doesNotMatch(src, /sleep\(1000\)/)
  assert.match(src, /waitQuiet\(S, SHOT_QUIET_MS, SHOT_QUIET_CAP_MS\)/)
  assert.equal(SHOT_QUIET_MS, 400)
  assert.equal(SHOT_QUIET_CAP_MS, 1000)
})

test('#3437 等畫面安靜：畫面不動就在安靜窗後回 true，一直在變就等到上限回 false（等於原本的固定等待）', async () => {
  const calm = await runQuiet(0, 150, 1000)
  assert.equal(calm.ok, true)
  assert.ok(calm.ms >= 150 && calm.ms < 600, `安靜的頁面應約 150ms 回來，實際 ${calm.ms}`)
  const busy = await runQuiet(20, 150, 500)
  assert.equal(busy.ok, false)
  assert.ok(busy.ms >= 480, `一直在變的頁面要等到上限，實際 ${busy.ms}`)
})

test('#3437 等畫面安靜：頁面評估丟錯或沒回結果時，補等到上限才回來（不比舊版的固定等待短）', async () => {
  const cap = 300
  for (const S of [async () => { throw new Error('頁面已關') }, async () => ({ result: { value: undefined } }), async () => ({ result: { value: false } })]) {
    const t0 = performance.now()
    const ok = await waitQuiet(S, 100, cap)
    const ms = performance.now() - t0
    assert.equal(ok, false)
    assert.ok(ms >= cap - 20, `沒有安靜時要補等到上限 ${cap}ms，實際只等 ${ms}ms`)
  }
  const t1 = performance.now()
  assert.equal(await waitQuiet(async () => ({ result: { value: true } }), 100, cap), true)
  assert.ok(performance.now() - t1 < 100, '已經安靜就不用補等')
})
