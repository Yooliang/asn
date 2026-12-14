// #2830：Linux 起手檢查時主線剛好往前（子程序結束碼 75），自動發佈不記失敗、下一輪重做；連續第 3 次照舊記失敗。
import test from 'node:test'
import assert from 'node:assert/strict'
import { runOnce } from '../../../release/auto_publish.mjs'
import { EXIT_HEAD_BEHIND } from '../../../release/auto_publish_core.mjs'
import { STATE, env, row, opts, lastState, seededState } from '../helpers/auto-publish-env.mjs'

const BEHIND = EXIT_HEAD_BEHIND

// 電腦版 0.2.45 已發、輪到同版 Linux；子程序依序回給定的結束碼
const linuxReady = (statuses) => {
  const done = { 'desktop@0.2.44': { result: 'seeded' }, 'linux@0.2.44': { result: 'seeded' }, 'desktop@0.2.45': { result: 'published', at: 'x', runId: '111' } }
  const e = env({
    desktopRows: [row('v0.2.45', 111)], linuxRows: [row('linux-v0.2.45', 222)],
    files: { [STATE]: JSON.stringify(seededState({ done })) },
  })
  e.deps.spawn = (bin, args) => { e.calls.spawn.push([bin, args]); return { status: statuses.shift(), stdout: '', stderr: '' } }
  return { ...e, round: async () => (await runOnce(opts, e.deps)).outcome }
}

test('#2830 起手時主線剛好往前：試跑、正式都不記失敗、不貼群組，下一輪重做同一步', async () => {
  const e = linuxReady([BEHIND, BEHIND, 0, BEHIND, 0])
  assert.deepEqual([await e.round(), await e.round()], ['head-behind', 'head-behind'])
  assert.equal(lastState(e.fsMap).inflight, null)
  assert.equal(lastState(e.fsMap).done['linux@0.2.45'], undefined)
  assert.equal(await e.round(), 'dryRun')
  assert.equal(lastState(e.fsMap).behind, undefined, '成功後次數歸零')
  assert.equal(await e.round(), 'head-behind')
  assert.ok(lastState(e.fsMap).pending['linux@0.2.45'], '正式發佈的待辦還在')
  assert.equal(await e.round(), 'publish')
  assert.deepEqual(e.calls.spawn.map(([, a]) => a.includes('--dry-run')), [true, true, true, false, false])
  assert.equal(lastState(e.fsMap).done['linux@0.2.45'].result, 'published')
  assert.equal(e.calls.posts.length, 0)
  assert.equal(e.calls.logs.filter(l => /主線剛好往前（第 \d 次）/.test(l)).length, 3, '每次重做留一行')
})

test('#2830 連續第 3 次還是一樣就照舊記失敗、回報一次，之後不再跑', async () => {
  const e = linuxReady([BEHIND, BEHIND, BEHIND])
  assert.deepEqual([await e.round(), await e.round(), await e.round()], ['head-behind', 'head-behind', 'dryRun-failed'])
  assert.equal(lastState(e.fsMap).done['linux@0.2.45'].result, 'dryrun-failed')
  assert.equal(e.calls.posts.length, 1)
  assert.match(e.calls.posts[0], /連續 3 次遇到主線剛好往前/)
  await e.round()
  assert.equal(e.calls.spawn.length, 3)
})
