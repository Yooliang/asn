import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { remoteTagList, run, setup, spawnGit } from '../helpers/release-line-tag-rig.mjs'
import { realTagCheck } from '../../../release/release_auto.mjs'

test('#4661 打標籤：Update branch 把主線併進發版線，不准打；沒有任何標籤被推', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['checkout', '--quiet', '-B', 'adv', 'origin/main'])
    fs.writeFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), 'app/ui/after.mjs'), 'export const a = 1\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'after'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
    git(['fetch', '--quiet', 'origin', 'main'])
    git(['checkout', '--quiet', '-B', 'rel', 'origin/release/0.3.30'])
    git(['merge', '--quiet', '--no-ff', 'origin/main', '-m', 'Merge branch main into release/0.3.30'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const r = run(git, gh)
    assert.equal(r.status, 'blocked', r.text)
    assert.match(r.text, /合併提交|起點|差異/)
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：有人手動把合併提交推上發版線再打標籤，標籤檢查擋下', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['checkout', '--quiet', '-B', 'adv', 'origin/main'])
    fs.writeFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), 'app/ui/after.mjs'), 'export const a = 1\n')
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'after'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
    git(['fetch', '--quiet', 'origin', 'main'])
    git(['checkout', '--quiet', '-B', 'rel', 'origin/release/0.3.30'])
    git(['merge', '--quiet', '--no-ff', 'origin/main', '-m', 'Update branch'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const sha = git(['rev-parse', 'HEAD']).trim()
    const check = realTagCheck({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh })
    const verdict = check('v0.3.30', 'v', sha)
    assert.equal(verdict.ok, false)
    assert.match(verdict.problems.join('；'), /合併提交|起點/)
  })
})

test('#4661 打標籤：起點上 Linux 建置沒跑過，標籤檢查擋下', () => {
  setup({ packs: 8, lineGh: { noLinux: true } }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const check = realTagCheck({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh })
    const verdict = check('v0.3.30', 'v', tip)
    assert.equal(verdict.ok, false)
    assert.match(verdict.problems.join('；'), /ASN Linux 建置/)
  })
})

test('#5097 打標籤：沒有總開關，發版線上的標籤一律接受，舊的 lineEnabled 傳 false 也不擋', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    for (const extra of [{}, { lineEnabled: false }]) {
      const verdict = realTagCheck({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh, ...extra })('v0.3.30', 'v', tip)
      assert.equal(verdict.ok, true, verdict.problems?.join('；'))
    }
  })
})

test('#4661 打標籤：PR 不是草稿、掛了停發版、內文起點對不上，各自不打', () => {
  for (const [extra, expect] of [[{ draft: false }, /草稿/], [{ labels: [{ name: '停發版' }] }, /停發版/], [{ body: '起點：' + 'a'.repeat(40) }, /起點/]]) {
    setup({ packs: 8, lineGh: extra }, ({ git, gh }) => {
      const r = run(git, gh)
      assert.equal(r.status, 'blocked', r.text)
      assert.match(r.text, expect)
      assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
    })
  }
})

test('#4661 打標籤：版本提交底下墊了合併提交或改別的檔的提交，起點不在主線上，不准打', () => {
  for (const kind of ['merge', 'other']) {
    setup({ packs: 8 }, ({ git, gh }) => {
      const top = git(['rev-parse', '--show-toplevel']).trim()
      git(['checkout', '--quiet', '-B', 'adv', 'origin/main'])
      fs.writeFileSync(path.join(top, 'app/ui/after.mjs'), 'export const a = 1\n')
      git(['add', '.'])
      git(['commit', '--quiet', '-m', 'after'])
      git(['push', '--quiet', 'origin', 'HEAD:refs/heads/main'])
      git(['fetch', '--quiet', 'origin', 'main'])
      git(['checkout', '--quiet', '-B', 'rel', 'origin/release/0.3.30'])
      if (kind === 'merge') git(['merge', '--quiet', '--no-ff', 'origin/main', '-m', 'Update branch'])
      else { fs.writeFileSync(path.join(top, 'app/ui/stray.mjs'), 'export const s = 1\n'); git(['add', '.']); git(['commit', '--quiet', '-m', 'stray']) }
      fs.appendFileSync(path.join(top, 'app/CHANGELOG.md'), '\n')
      git(['commit', '--quiet', '-am', 'notes only'])
      git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
      const r = run(git, gh)
      assert.equal(r.status, 'blocked', r.text)
      assert.match(r.text, /起點/)
      assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
      const verdict = realTagCheck({ git: spawnGit(top), gh })('v0.3.30', 'v', git(['rev-parse', 'HEAD']).trim())
      assert.equal(verdict.ok, false)
      assert.match(verdict.problems.join('；'), /起點/)
    })
  }
})
