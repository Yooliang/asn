import { test } from 'node:test'
import assert from 'node:assert/strict'
import { versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { membersSince } from '../../../release/release_pr.mjs'
import { isSyncTitle, lineTitleOf } from '../../../release/release_line.mjs'
import { syncBranchOf, syncTitleOf } from '../../../release/line_merge_back.mjs'
import { STOP_LABEL as STOP_IN_RELEASE } from '../../../release/release_gate.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { memberOf } from '../../../site_console/collector/pack-lib.mjs'
import { isSync, STOP_LABEL, SYNC_FILES } from '../../../site_console/collector/pack-rules.mjs'

function packWithSync({ git, work }, title) {
  git(['checkout', '--quiet', '-B', 'sync', 'origin/main'])
  for (const [file, text] of Object.entries(versionFiles('0.3.30'))) fs.writeFileSync(path.join(work, file), text)
  git(['commit', '--quiet', '-am', title])
  git(['checkout', '--quiet', '-B', 'later', 'origin/main'])
  fs.writeFileSync(path.join(work, 'app/ui/later.mjs'), 'export const later = 1\n')
  git(['add', '.'])
  git(['commit', '--quiet', '-m', 'later'])
  git(['checkout', '--quiet', '-B', 'pack', 'origin/main'])
  git(['merge', '--quiet', '--no-ff', 'sync', '-m', `Merge pull request #4400: ${title}`])
  git(['merge', '--quiet', '--no-ff', 'later', '-m', 'Merge pull request #301: 修後來的毛病'])
  git(['checkout', '--quiet', '-B', 'main', 'origin/main'])
  git(['merge', '--quiet', '--no-ff', 'pack', '-m', 'Merge pull request #302 from Yooliang/pack/auto-9', '-m', '合併包 auto-9： #4400 #301'])
  return membersSince(git, 'origin/main', 'main')
}

test('#7160 搭包進主線的版號合回不寫進下一版的更新說明，也不算漏掉', () => {
  withRepo({}, ctx => {
    const { members, missing } = packWithSync(ctx, syncTitleOf('0.3.30'))
    assert.deepEqual(members.map(m => m.number), [301])
    assert.deepEqual(missing, [])
  })
})

test('#7160 標題不是版號合回的，一樣要寫進更新說明', () => {
  withRepo({}, ctx => {
    assert.deepEqual(packWithSync(ctx, 'release: 0.3.30').members.map(m => m.number).sort((a, b) => a - b), [301, 4400])
  })
})

test('#7160 認版號合回的標題，跟發版程式寫的那一個一致', () => {
  assert.ok(isSyncTitle(syncTitleOf('0.4.16')))
  for (const t of [lineTitleOf('0.4.16'), `改善：${syncTitleOf('0.4.16')}`, `${syncTitleOf('0.4.16')}了`]) assert.ok(!isSyncTitle(t), t)
})

test('#7160 合併包認的分支、標題、能動的檔、停發版的標籤，都跟發版程式寫的一致', () => {
  assert.ok(isSync({ headRefName: syncBranchOf('0.4.16'), isCrossRepository: false }))
  assert.equal(memberOf({ message: `Merge pull request #1: ${syncTitleOf('0.4.16')}`, parents: [{ sha: 'a' }, { sha: 'b' }] }).sync, true)
  assert.deepEqual([...SYNC_FILES].sort(), [...COMMIT_PATHS].sort())
  assert.equal(STOP_LABEL, STOP_IN_RELEASE)
})
