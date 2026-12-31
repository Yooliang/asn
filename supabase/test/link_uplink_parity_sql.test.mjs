import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { EVIDENCE, READ } from './_retry_cases.mjs'
import { skip, world } from './_retry_world.mjs'
import { both } from './_uplink_world.mjs'

closeAtEnd()

for (const [action, e] of Object.entries(EVIDENCE)) {
  test(`#6205 兩個入口同一條路：${action} 的狀態、內文、門鈴與寫到的表都相同`, { skip }, async t => {
    const [https, link] = await both(t, action, e.req, e.before, e.kind === READ && !e.before ? await world() : null)
    assert.equal(https.status, 200, JSON.stringify(https.body))
    assert.deepEqual(link, https)
  })
}
