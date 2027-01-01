import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { jobsOf, stepsOf, textOf } from '../helpers/workflow-model.mjs'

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

function runGate(raw, shardsResult, nodeExit) {
  const step = stepsOf(jobs(raw)['linux-smoke-gate']).find(x => String(x.run ?? '').includes('smoke-shard-gate.mjs'))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-gate-9605-'))
  fs.writeFileSync(path.join(dir, 'node'), `#!/bin/sh\nexit ${nodeExit}\n`, { mode: 0o755 })
  const r = spawnSync('bash', ['-c', step.run], { env: { PATH: `${dir}:${process.env.PATH}`, SHARDS_RESULT: shardsResult, MANIFESTS: dir }, encoding: 'utf8' })
  fs.rmSync(dir, { recursive: true, force: true })
  return r.status
}

test('#9605 gate 真的跑：清單核對過、分片全成功才綠；分片失敗或取消，即使清單齊也紅', () => {
  assert.equal(runGate(src, 'success', 0), 0)
  assert.notEqual(runGate(src, 'failure', 0), 0)
  assert.notEqual(runGate(src, 'cancelled', 0), 0)
  assert.notEqual(runGate(src, 'success', 1), 0)
})

test('#9605 壞例子：拿掉分片結果判斷，分片失敗也綠的 gate 會被上一條抓到', () => {
  const weak = src.replace('if [ "$SHARDS_RESULT" != "success" ]; then', 'if false; then')
  assert.notEqual(weak, src)
  assert.equal(runGate(weak, 'failure', 0), 0)
})
