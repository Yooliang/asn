import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { withRepo } from '../helpers/release-line-repo.mjs'
import { createGh, lineGh, openLine, remoteTagList, run, setup } from '../helpers/release-line-tag-rig.mjs'
import { main } from '../../../release/release_pr.mjs'

test('#4661 打標籤：連發兩版——第二版的更新說明底稿是第一版的，主線沒更新，也要能打', () => {
  withRepo({ packs: 8 }, ({ git, merges }) => {
    const top = git(['rev-parse', '--show-toplevel']).trim()
    const body1 = openLine(git, createGh())
    const gh1 = lineGh({ git, body: body1 })
    gh1.open = 'release/0.3.30'
    gh1.version = '0.3.30'
    assert.equal(run(git, gh1).status, 'tagged')
    git(['checkout', '--quiet', '-B', 'main', 'origin/main'])
    for (let i = 20; i < 26; i++) {
      git(['checkout', '--quiet', '-b', `pack-${i}`, 'main'])
      git(['checkout', '--quiet', '-b', `member-${i}`])
      fs.writeFileSync(path.join(top, `app/ui/g${i}.mjs`), `export const n = ${i}\n`)
      git(['add', '.'])
      git(['commit', '--quiet', '-m', `work ${i}`])
      git(['checkout', '--quiet', `pack-${i}`])
      git(['merge', '--quiet', '--no-ff', `member-${i}`, '-m', `Merge pull request #11${i}: 修第 ${i} 個新毛病（#910${i}）`])
      git(['checkout', '--quiet', 'main'])
      git(['merge', '--quiet', '--no-ff', `pack-${i}`, '-m', `Merge pull request #30${i} from Yooliang/pack/auto-${i}`, '-m', `合併包 auto-${i}： #11${i}`])
    }
    git(['push', '--quiet', 'origin', 'main'])
    const body2 = openLine(git, createGh({ published: ['v0.3.29', 'v0.3.30'] }))
    const gh2 = lineGh({ git, body: body2 })
    gh2.open = 'release/0.3.31'
    gh2.version = '0.3.31'
    const r = run(git, gh2)
    assert.equal(r.status, 'tagged', r.text)
    git(['fetch', '--quiet', 'origin', 'release/0.3.31'])
    const changelog = git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.match(changelog, /## 0\.3\.31（[\s\S]*## 0\.3\.30（[\s\S]*## 0\.3\.29（/)
    assert.ok(remoteTagList(git).includes('v0.3.31'))
  })
})

test('#4661 打標籤：更新說明被動過手腳（底稿的舊段落被改、或多加一段），不打', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const top = git(['rev-parse', '--show-toplevel']).trim()
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    git(['checkout', '--quiet', '-B', 'rel', 'FETCH_HEAD'])
    const file = path.join(top, 'app/CHANGELOG.md')
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('改善：舊的一條', '改善：被改過的一條'))
    git(['commit', '--quiet', '-am', 'tamper'])
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const r = run(git, gh)
    assert.equal(r.status, 'blocked', r.text)
    assert.match(r.text, /一字不差|剛好一段/)
  })
})

test('#4661 打標籤與開線：最近的 Release 是草稿就略過，取下一個已上架的', () => {
  withRepo({ tags: ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30'] }, ({ git }) => {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release-abandoned/0.3.30'])
    const logs = []
    const code = main(['--release-line', '--dry-run'], { git, gh: createGh({ published: ['v0.3.29'], drafts: ['v0.3.30'] }), log: m => logs.push(m), warn: m => logs.push(m), now: new Date('2026-12-15T20:00:00Z'), floor: '0.0.0' })
    assert.equal(code, 0)
    assert.match(logs.join('\n'), /從最近上架的 v0\.3\.29 起算/)
  })
})

test('#4661 打標籤：版本提交自己的檢查紅了或還在跑，不打標籤、一個都不推；綠了下一輪才打', () => {
  const green = [{ workflowName: 'ASN Node 測試', status: 'completed', conclusion: 'success' }, { workflowName: 'ASN 後端測試', status: 'completed', conclusion: 'success' }, { workflowName: 'ASN Linux 建置', status: 'completed', conclusion: 'success' }]
  const withNode = result => green.map(c => (c.workflowName === 'ASN Node 測試' ? { ...c, ...result } : c))
  setup({ packs: 8, lineGh: { tipChecks: withNode({ conclusion: 'failure' }) } }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    gh.tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const red = run(git, gh)
    assert.notEqual(red.status, 'tagged', red.text)
    assert.match(red.text, /發版線提交的檢查「ASN Node 測試」失敗了/)
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
  })
  setup({ packs: 8, lineGh: { tipChecks: withNode({ status: 'in_progress', conclusion: null }) } }, ({ git, gh }) => {
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    gh.tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const waiting = run(git, gh)
    assert.notEqual(waiting.status, 'tagged', waiting.text)
    assert.match(waiting.text, /ASN Node 測試」還在跑/)
    assert.deepEqual(remoteTagList(git).filter(t => /0\.3\.30/.test(t)), [])
  })
})
