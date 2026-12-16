import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CUT_WINDOW, pickCutCommit, STOP_LABEL } from '../../../release/release_gate.mjs'
import { MAIN_MUST_PASS } from '../../../release/tag_check.mjs'
import { gitIn } from '../helpers/backend-deploy-repo.mjs'

const MIGRATION = 'supabase/migrations/20261201000000_cut.sql'

function withMain(count, body, { extra = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-cut-4661-'))
  try {
    gitIn(dir)(['init', '--quiet', '--bare', '--initial-branch=main', 'origin.git'])
    gitIn(dir)(['clone', '--quiet', 'origin.git', 'work'])
    const work = path.join(dir, 'work')
    const git = gitIn(work)
    const put = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true })
      fs.writeFileSync(path.join(work, file), text)
    }
    git(['checkout', '--quiet', '-B', 'main'])
    put('app/ui/base.mjs', 'export const v = 0')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'start'])
    git(['tag', 'v0.3.28'])
    git(['push', '--quiet', 'origin', 'main', 'v0.3.28'])
    const merges = []
    for (let i = 1; i <= count; i++) {
      git(['checkout', '--quiet', '-b', `pack/auto-${i}`])
      put(`app/ui/p${i}.mjs`, `export const v = ${i}`)
      for (const [file, text] of Object.entries(extra[i] ?? {})) put(file, text)
      git(['add', '.'])
      git(['commit', '--quiet', '-m', `pack ${i}`])
      git(['checkout', '--quiet', 'main'])
      git(['merge', '--quiet', '--no-ff', '-m', `Merge pull request #${4100 + i} from Yooliang/pack/auto-${i}`, `pack/auto-${i}`])
      merges.push(git(['rev-parse', 'HEAD']).trim())
    }
    git(['push', '--quiet', 'origin', 'main'])
    body({ git, merges })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

const ghOf = ({ pending = [], held = [] } = {}) => args => {
  if (args[0] === 'api') return JSON.stringify(held.map(number => ({ number })))
  const sha = args[args.indexOf('--commit') + 1]
  const done = !pending.includes(sha)
  return JSON.stringify(MAIN_MUST_PASS.map((workflowName, i) => ({
    workflowName, databaseId: i, status: done ? 'completed' : 'in_progress', conclusion: done ? 'success' : null, createdAt: '2026-12-16T00:00:00Z',
  })))
}

test('#4661 最新提交的檢查還在跑：往回挑最近一個全綠、包數夠的提交', () => {
  withMain(8, ({ git, merges }) => {
    const r = pickCutCommit({ git, gh: ghOf({ pending: [merges[7], merges[6]] }) })
    assert.equal(r.pick.sha, merges[5])
    assert.equal(r.pick.packs.length, 6)
    assert.deepEqual(r.tried.map(t => t.sha), [merges[7], merges[6], merges[5]])
    assert.match(r.tried[0].decision.checks[1].text, /還在跑/)
  })
})

test('#4661 全綠的提交包數不到門檻：不發，而且不再往更舊的找', () => {
  withMain(7, ({ git, merges }) => {
    const r = pickCutCommit({ git, gh: ghOf({ pending: [merges[6], merges[5], merges[4]] }) })
    assert.equal(r.pick, null)
    assert.deepEqual(r.tried.map(t => t.sha), [merges[6], merges[5], merges[4], merges[3]])
  })
})

test('#4661 有人喊停：不發，只看最新一個就停', () => {
  withMain(8, ({ git, merges }) => {
    const r = pickCutCommit({ git, gh: ghOf({ held: [3790] }) })
    assert.equal(r.pick, null)
    assert.equal(r.tried.length, 1)
    assert.ok(r.tried[0].decision.checks[3].text.includes(STOP_LABEL))
  })
})

test('#4661 候選最多看 CUT_WINDOW 個提交', () => {
  assert.equal(CUT_WINDOW, 15)
  withMain(20, ({ git, merges }) => {
    const r = pickCutCommit({ git, gh: ghOf({ pending: merges }), limit: 3 })
    assert.equal(r.pick, null)
    assert.equal(r.tried.length, 3)
  })
})

test('#4661 後台紀錄比挑中的提交新：之後才加的 migration 不算這一版沒部署', () => {
  withMain(8, ({ git, merges }) => {
    for (const side of ['db', 'fn']) {
      git(['tag', `backend-${side}/20261201T000000000Z/start`, merges[7]])
      git(['tag', `backend-${side}/20261201T000000000Z/done`, merges[7]])
    }
    git(['push', '--quiet', 'origin', '--tags'])
    const r = pickCutCommit({ git, gh: ghOf({ pending: [merges[7], merges[6]] }) })
    assert.equal(r.pick.sha, merges[5])
    assert.equal(r.pick.backend.state, 'none')
  }, { extra: { 7: { [MIGRATION]: 'select 1;' } } })
})

test('#4661 挑中的提交自己帶的 migration 還沒部署：不發', () => {
  withMain(8, ({ git, merges }) => {
    for (const side of ['db', 'fn']) {
      git(['tag', `backend-${side}/20261201T000000000Z/start`, 'v0.3.28'])
      git(['tag', `backend-${side}/20261201T000000000Z/done`, 'v0.3.28'])
    }
    git(['push', '--quiet', 'origin', '--tags'])
    const r = pickCutCommit({ git, gh: ghOf() })
    assert.equal(r.pick, null)
    assert.equal(r.tried[0].decision.checks[2].state, 'no')
  }, { extra: { 3: { [MIGRATION]: 'select 1;' } } })
})
