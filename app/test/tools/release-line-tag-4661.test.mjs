import { test } from 'node:test'
import assert from 'node:assert/strict'
import { remoteTagList, run, setup, spawnGit } from '../helpers/release-line-tag-rig.mjs'

test('#4661 打標籤：發版線乾淨就把三個標籤打在版本提交上，打齊就關掉 PR（不合併）', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const r = run(git, gh)
    assert.equal(r.status, 'tagged', r.text)
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)).sort(), ['android-v0.3.30', 'linux-v0.3.30', 'v0.3.30'])
    assert.equal(git(['ls-remote', 'origin', 'refs/tags/v0.3.30']).split('\t')[0], tip)
    assert.ok(gh.calls.some(a => a[1] === 'close' && a[2] === '4300'))
    assert.ok(!gh.calls.some(a => a[1] === 'merge'))
  })
})

test('#4661 打標籤：已經有的標籤指到別的提交，不補打剩下的，三個標籤不准指到不同內容', () => {
  setup({ packs: 8 }, ({ git, gh, merges }) => {
    git(['push', '--quiet', 'origin', `${merges[0]}:refs/tags/android-v0.3.30`])
    const r = run(git, gh)
    assert.equal(r.status, 'waiting', r.text)
    assert.match(r.text, new RegExp(`android-v0\\.3\\.30 在 ${merges[0].slice(0, 8)}.*不是同一個`))
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), ['android-v0.3.30'])
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：三個標籤都在、其中一個指到別處，不算打齊：PR 不關，回報原因', () => {
  setup({ packs: 8 }, ({ git, gh, merges }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    git(['push', '--quiet', 'origin', `${tip}:refs/tags/v0.3.30`, `${tip}:refs/tags/linux-v0.3.30`, `${merges[0]}:refs/tags/android-v0.3.30`])
    const r = run(git, gh)
    assert.equal(r.status, 'waiting', r.text)
    assert.match(r.text, /不是同一個/)
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：上一輪只推了一個標籤（指到同一個提交）時，這輪補打剩下兩個，三個指到同一個提交', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    git(['push', '--quiet', 'origin', `${tip}:refs/tags/v0.3.30`])
    const r = run(git, gh)
    assert.equal(r.status, 'tagged', r.text)
    assert.deepEqual(r.tagged.sort(), ['android-v0.3.30', 'linux-v0.3.30'])
    for (const t of ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30']) assert.equal(git(['ls-remote', 'origin', `refs/tags/${t}`]).split('\t')[0], tip, t)
  })
})

test('#4661 打標籤：外部 fork 的 PR 不算；沒有發版線就閒著', () => {
  setup({ packs: 8, lineGh: { cross: true } }, ({ git, gh }) => {
    assert.equal(run(git, gh).status, 'idle')
    gh.open = null
    assert.equal(run(git, gh).status, 'idle')
  })
})

test('#4661 打標籤：標籤已經齊了但 PR 還開著（上一輪沒關成），這輪只關 PR', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    assert.equal(run(git, gh).status, 'tagged')
    gh.calls.length = 0
    const again = run(git, gh)
    assert.equal(again.status, 'closed', again.text)
    assert.ok(gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：只報告模式不推標籤、也不關 PR', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const r = run(git, gh, { dryRun: true })
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
    assert.match(r.text, /只報告，沒推/)
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 打標籤：推標籤被拒不算打好，回「等一下」講原因、PR 不關', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const real = spawnGit(git(['rev-parse', '--show-toplevel']).trim())
    const refused = args => (args[0] === 'push' && String(args.at(-1)).includes('refs/tags/') ? { status: 1, stdout: '', stderr: 'remote: 拒絕推送' } : real(args))
    const r = run(git, gh, { git: refused })
    assert.equal(r.status, 'waiting', r.text)
    assert.match(r.text, /推標籤.*拒絕推送/)
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
    assert.ok(!gh.calls.some(a => a[1] === 'close'))
  })
})
