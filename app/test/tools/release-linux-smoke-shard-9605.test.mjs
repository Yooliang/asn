import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { jobsOf, textOf } from '../helpers/workflow-model.mjs'

const root = new URL('../../../', import.meta.url)
const FILE = '.github/workflows/asn-release-linux.yml'
const src = fs.readFileSync(new URL(FILE, root), 'utf8').replace(/\r\n/g, '\n')
const jobs = (raw = src) => jobsOf(raw)

test('#9605 發版冒煙：不留在 linux 工作，四片並行並留情境清單', () => {
  const smoke = textOf(jobs()['linux-smoke'])
  assert.ok(smoke.includes('test/smoke/smoke-ui.mjs'))
  assert.ok(!textOf(jobs().linux).includes('test/smoke/smoke-ui.mjs'))
  assert.deepEqual(jobs()['linux-smoke'].strategy?.matrix?.shard, ['1', '2', '3', '4'])
  assert.ok(smoke.includes('--shard=') && smoke.includes('--manifest='))
  assert.ok(smoke.includes('fonts-droid-fallback') && smoke.includes('prep.mjs'))
})

test('#9605 linux-smoke-gate 核對四片加總，發版的來源證明與通知都要等它', () => {
  const gate = textOf(jobs()['linux-smoke-gate'])
  assert.ok(gate.includes('smoke-shard-gate.mjs') && gate.includes('--shards 4'))
  assert.ok(gate.includes('SHARDS_RESULT'))
  assert.ok((jobs()['attest-linux'].needs ?? []).includes('linux-smoke-gate'))
  assert.ok((jobs().notify.needs ?? []).includes('linux-smoke-gate'))
})

test('#9605 壞例子：冒煙放回 linux 工作、少一片、gate 沒被等，都會紅', () => {
  const bad = src.replace("shard: [1, 2, 3, 4]", "shard: [1, 2, 3]")
  assert.notDeepEqual(jobs(bad)['linux-smoke'].strategy.matrix.shard, ['1', '2', '3', '4'])
  const noWait = src.replace('      - linux-bridge\n      - linux-smoke-gate\n', '      - linux-bridge\n')
  assert.ok(!(jobs(noWait)['attest-linux'].needs ?? []).includes('linux-smoke-gate'))
})
