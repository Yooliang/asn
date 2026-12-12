import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { quietSource, SHOT_QUIET_MS, SHOT_QUIET_CAP_MS } from '../smoke/lib/scenario-page.mjs'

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
