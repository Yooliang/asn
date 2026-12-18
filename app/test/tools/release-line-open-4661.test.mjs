import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { ENABLED, gitIn, json, versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import { abandonLine, latestVersion, lineSwitchProblem, main, OPENED_MARKER, skippedVersions, SKIPPED_NOTE, writeRelease } from '../../../release/release_pr.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { MAIN_LINE_MUST_PASS } from '../../../release/tag_check.mjs'

function fakeGh({ pending = [], open = [], heads = {}, published = ['v0.3.29'], noLinux = false, apiFail = [] } = {}) {
  const calls = []
  const gh = args => {
    calls.push(args)
    if (args[0] === 'run') {
      const sha = args[args.indexOf('--commit') + 1]
      const done = !pending.includes(sha)
      return JSON.stringify(MAIN_LINE_MUST_PASS.filter(n => !(noLinux && n === 'ASN Linux 建置')).map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: done ? 'completed' : 'in_progress', conclusion: done ? 'success' : null, createdAt: '2026-12-15T00:00:00Z', attempt: 1 })))
    }
    if (args[0] === 'api' && /\/releases\/tags\//.test(args[1])) {
      const tag = args[1].split('/').pop()
      if (apiFail.includes(tag)) throw Object.assign(new Error('gh: Internal Server Error (HTTP 500)'), { stderr: 'HTTP 500' })
      if (published.includes(tag)) return JSON.stringify({ draft: false })
      throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' })
    }
    if (args[0] === 'api') return '[]'
    if (args[1] === 'list') return JSON.stringify(args.includes('--head') ? (heads[args[args.indexOf('--head') + 1]] ?? []) : open)
    if (args[1] === 'close') return ''
    calls.body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')
    return 'https://github.com/Yooliang/asn/pull/4300\n'
  }
  return { gh, calls }
}

const start = (git, gh, argv) => {
  const logs = []
  const code = main(argv, { git, gh, log: m => logs.push(m), warn: m => logs.push(m), now: new Date('2026-12-15T20:00:00Z') })
  return { code, logs: logs.join('\n') }
}

test('#4661 開線：最新提交的檢查還在跑，從往回找到的綠提交切線；版號提交的父提交就是起點，不含後來的包', () => {
  withRepo({}, ({ git, merges }) => {
    const { gh, calls } = fakeGh({ pending: [merges[5]] })
    const { code, logs } = start(git, gh, ['--release-line'])
    assert.equal(code, 0, logs)
    assert.match(logs, new RegExp(`${OPENED_MARKER} 0\\.3\\.30 4300`))
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    assert.equal(git(['rev-parse', 'FETCH_HEAD^']).trim(), merges[4])
    for (const [file, text] of Object.entries(versionFiles('0.3.30'))) assert.equal(git(['show', `FETCH_HEAD:${file}`]), text, file)
    assert.deepEqual(git(['diff', '--name-only', merges[4], 'FETCH_HEAD']).trim().split('\n').sort(), [...COMMIT_PATHS].sort())
    const changelog = git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.match(changelog, /修正：第 5 個毛病/)
    assert.doesNotMatch(changelog, /第 6 個毛病/)
    assert.ok(calls.body.includes(`起點：${merges[4]}`))
    assert.equal(git(['rev-parse', 'origin/main']).trim(), merges[5])
  })
})

test('#4661 開線：起點上發布線的總開關沒打開就不開（而且講原因）', () => {
  withRepo({ enabled: false }, ({ git }) => {
    const { gh } = fakeGh()
    const { code, logs } = start(git, gh, ['--release-line'])
    assert.equal(code, 0)
    assert.match(logs, /總開關還沒打開/)
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim(), '')
  })
})

test('#4661 開線：主線最新提交把總開關關掉、檢查還在跑，往回挑到開著的起點也不開', () => {
  withRepo({}, ({ git, work }) => {
    git(['checkout', '--quiet', 'main'])
    fs.writeFileSync(path.join(work, 'release/release_line.mjs'), 'export const RELEASE_LINE_ENABLED = false\n')
    git(['commit', '--quiet', '-am', '關掉總開關'])
    git(['push', '--quiet', 'origin', 'main'])
    const tip = git(['rev-parse', 'HEAD']).trim()
    git(['checkout', '--quiet', '--detach', 'v0.3.29'])
    const { gh } = fakeGh({ pending: [tip] })
    const { code, logs } = start(git, gh, [])
    assert.equal(code, 0, logs)
    assert.match(logs, new RegExp(`不開發版線：主線最新提交 ${tip.slice(0, 8)} 上發布線的總開關還沒打開`))
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim(), '')
  })
})

test('#4661 開線：主線上的版號停在舊的也照開，版號取標籤最大值加一，更新說明用最近上架那版的 CHANGELOG 當底稿', () => {
  withRepo({ fileVersion: '0.3.28', changelogTop: '0.3.28' }, ({ git }) => {
    const { gh } = fakeGh()
    const { code, logs } = start(git, gh, ['--release-line'])
    assert.equal(code, 0, logs)
    git(['fetch', '--quiet', 'origin', 'release/0.3.30'])
    assert.equal(git(['show', 'FETCH_HEAD:app/package.json']), json('0.3.30'))
    const changelog = git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.match(changelog, /^# 版本記錄\n\n## 0\.3\.30（/)
    assert.match(changelog, /## 0\.3\.28（2026-12-15）/)
  })
})

test('#4661 開線：總開關只出現在註解裡、或讀不到檔，都不算打開', () => {
  withRepo({}, ({ git }) => {
    git(['checkout', '--quiet', '--detach', 'origin/main'])
    fs.writeFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), 'release/release_line.mjs'), '// export const RELEASE_LINE_ENABLED = true\nexport const RELEASE_LINE_ENABLED = false\n')
    git(['commit', '--quiet', '-am', 'comment only'])
    assert.match(lineSwitchProblem(git, 'HEAD'), /總開關還沒打開/)
    assert.match(lineSwitchProblem(git, 'HEAD:nowhere'), /讀不到/)
  })
})

test('#4661 開線：開著的發版線或合回 PR、遠端已有同名分支都擋下；--dry-run 不推不開', () => {
  withRepo({}, ({ git }) => {
    const open = start(git, fakeGh({ open: [{ number: 4290, headRefName: 'release/0.3.30', isCrossRepository: false }] }).gh, ['--release-line'])
    assert.match(open.logs, /已經有開著的發版線或合回 PR（#4290）/)
    const fork = start(git, fakeGh({ open: [{ number: 4291, headRefName: 'release/0.3.30', isCrossRepository: true }] }).gh, ['--release-line', '--dry-run'])
    assert.doesNotMatch(fork.logs, /已經有開著的發版線或合回 PR/)
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const exists = start(git, fakeGh().gh, ['--release-line'])
    assert.match(exists.logs, /遠端已經有分支 release\/0\.3\.30/)
    git(['push', '--quiet', 'origin', ':refs/heads/release/0.3.30'])
    const dry = start(git, fakeGh().gh, ['--release-line', '--dry-run'])
    assert.match(dry.logs, /起點：[0-9a-f]{40}/)
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim(), '')
  })
})

test('#4661 開出來的是草稿 PR，標題標明不合併', () => {
  withRepo({}, ({ git }) => {
    const { gh, calls } = fakeGh()
    start(git, gh, ['--release-line'])
    const create = calls.find(a => a[1] === 'create')
    assert.ok(create.includes('--draft'))
    assert.match(create[create.indexOf('--title') + 1], /發版線，不合併/)
  })
})

test('#4661 放棄發版線：沒打過標籤就關 PR、刪分支；打過標籤就關 PR、分支留著、版號用掉；找不到就什麼都不做', () => {
  withRepo({}, ({ git }) => {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    const open = { number: 4300, isCrossRepository: false }
    const { gh, calls } = fakeGh({ heads: { 'release/0.3.30': [open, { number: 4399, isCrossRepository: true }] } })
    const logs = []
    const r = abandonLine({ git, gh, log: m => logs.push(m), version: '0.3.30' })
    assert.equal(r.done, true)
    assert.deepEqual(r.closed, [4300])
    assert.ok(calls.some(a => a[1] === 'close' && a[2] === '4300'))
    assert.ok(!calls.some(a => a[1] === 'close' && a[2] === '4399'))
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim(), '')
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.31'])
    git(['tag', 'v0.3.31'])
    git(['push', '--quiet', 'origin', 'v0.3.31'])
    const tagged = fakeGh({ heads: { 'release/0.3.31': [{ number: 4301, isCrossRepository: false }] } })
    const kept = abandonLine({ git, gh: tagged.gh, log: m => logs.push(m), version: '0.3.31' })
    assert.equal(kept.done, true)
    assert.deepEqual(kept.pushed, ['v0.3.31'])
    assert.ok(tagged.calls.some(a => a[1] === 'close' && a[2] === '4301'))
    assert.ok(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.31']).trim())
    assert.match(logs.join('\n'), /已經打過標籤（v0\.3\.31）/)
    const none = fakeGh()
    assert.equal(abandonLine({ git, gh: none.gh, log: m => logs.push(m), version: '0.3.40' }).done, false)
    assert.ok(!none.calls.some(a => a[1] === 'close'))
  })
})

test('#4661 參數：--abandon-line 不能配其他旗標、要有版號；不認得的照舊擋', () => {
  withRepo({}, ({ git }) => {
    const { gh } = fakeGh()
    assert.equal(start(git, gh, ['--abandon-line']).code, 2)
    assert.equal(start(git, gh, ['--abandon-line', '0.3.30', '--release-line']).code, 2)
    assert.equal(start(git, gh, ['--abandon-line', '0.3.30', '--dry-run']).code, 2)
    assert.equal(start(git, gh, ['--nope']).code, 2)
    assert.equal(start(git, gh, ['--abandon-line', 'abc']).code, 1)
  })
})

test('#4661 版號只看三種標籤的最大值，不看主線版號；只推成一個平台的也算', () => {
  withRepo({ fileVersion: '0.3.99', changelogTop: '0.3.99', tags: ['android-v0.3.30'] }, ({ git }) => {
    git(['fetch', '--quiet', 'origin'])
    assert.equal(latestVersion(git), '0.3.30')
  })
})

test('#4661 標籤打齊、還沒上架、PR 已關：不得再開下一條線；明確放棄留下記號之後才開，說明仍從最近上架的版本起算', () => {
  withRepo({ tags: ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30'] }, ({ git, merges }) => {
    const waiting = start(git, fakeGh({ published: ['v0.3.29'] }).gh, ['--release-line'])
    assert.match(waiting.logs, /版本 0\.3\.30 的標籤已經打了但還沒上架/)
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.31']).trim(), '')
    const abandoned = abandonLine({ git, gh: fakeGh().gh, log: () => {}, version: '0.3.30' })
    assert.equal(abandoned.done, true)
    const { gh, calls } = fakeGh({ published: ['v0.3.29'] })
    const { code, logs } = start(git, gh, ['--release-line'])
    assert.equal(code, 0, logs)
    assert.match(logs, new RegExp(`${OPENED_MARKER} 0\\.3\\.31 4300`))
    git(['fetch', '--quiet', 'origin', 'release/0.3.31'])
    assert.equal(git(['rev-parse', 'FETCH_HEAD^']).trim(), merges[5])
    const changelog = git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    for (let i = 1; i <= 6; i++) assert.match(changelog, new RegExp(`第 ${i} 個毛病`))
    assert.match(calls.body, /最近上架的 v0\.3\.29/)
  })
})

test('#4661 只推成一個平台的標籤、還沒上架：也不開新線', () => {
  withRepo({ tags: ['android-v0.3.30'] }, ({ git }) => {
    const { logs } = start(git, fakeGh().gh, ['--release-line'])
    assert.match(logs, /版本 0\.3\.30 的標籤已經打了但還沒上架/)
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.31']).trim(), '')
  })
})

test('#4661 更新說明的底稿取最近上架那版的標籤提交，不取起點：標籤在發版分支上、主線沒有那一段', () => {
  withRepo({ packs: 8 }, ({ git, merges }) => {
    git(['checkout', '--quiet', '-b', 'rel-0-3-30', merges[1]])
    fs.writeFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), 'app/CHANGELOG.md'), '# 版本記錄\n\n## 0.3.30（2026-12-15）\n- 新增：只在發版分支上的那一條\n\n## 0.3.29（2026-12-15）\n- 改善：舊的一條\n')
    for (const [file, text] of Object.entries(versionFiles('0.3.30'))) fs.writeFileSync(path.join(git(['rev-parse', '--show-toplevel']).trim(), file), text)
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'release: 0.3.30'])
    for (const t of ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30']) git(['tag', t])
    git(['push', '--quiet', 'origin', 'v0.3.30', 'android-v0.3.30', 'linux-v0.3.30'])
    git(['checkout', '--quiet', '--detach', 'origin/main'])
    const { code, logs } = start(git, fakeGh({ published: ['v0.3.29', 'v0.3.30'] }).gh, ['--release-line'])
    assert.equal(code, 0, logs)
    git(['fetch', '--quiet', 'origin', 'release/0.3.31'])
    const changelog = git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.match(changelog, /只在發版分支上的那一條/)
    assert.match(changelog, /## 0\.3\.31（/)
  })
})

test('#4661 查上架狀態出錯（不是找不到）：不當成沒上架，不開線', () => {
  withRepo({ tags: ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30'] }, ({ git }) => {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release-abandoned/0.3.30'])
    const { code, logs } = start(git, fakeGh({ apiFail: ['v0.3.30'] }).gh, ['--release-line'])
    assert.equal(code, 0)
    assert.match(logs, /HTTP 500/)
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.31']).trim(), '')
  })
})

test('#4661 兩個以上已上架的版本：取版號最大的那個當最近上架', () => {
  withRepo({ packs: 8 }, ({ git, merges }) => {
    git(['checkout', '--quiet', '-b', 'rel-0-3-30', merges[1]])
    const top = git(['rev-parse', '--show-toplevel']).trim()
    fs.writeFileSync(path.join(top, 'app/CHANGELOG.md'), '# 版本記錄\n\n## 0.3.30（2026-12-15）\n- 新增：第二版的那一條\n\n## 0.3.29（2026-12-15）\n- 改善：舊的一條\n')
    for (const [file, text] of Object.entries(versionFiles('0.3.30'))) fs.writeFileSync(path.join(top, file), text)
    git(['add', '.'])
    git(['commit', '--quiet', '-m', 'release: 0.3.30'])
    git(['tag', 'v0.3.30'])
    git(['push', '--quiet', 'origin', 'v0.3.30'])
    git(['checkout', '--quiet', '--detach', 'origin/main'])
    const { logs } = start(git, fakeGh({ published: ['v0.3.29', 'v0.3.30'] }).gh, ['--release-line', '--dry-run'])
    assert.match(logs, /從最近上架的 v0\.3\.30 起算/)
  })
})

test('#4661 放棄標籤是附註標籤的版號：記號照樣留下，指到提交', () => {
  withRepo({}, ({ git }) => {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.30'])
    git(['tag', '-a', 'v0.3.30', '-m', 'annotated'])
    git(['push', '--quiet', 'origin', 'v0.3.30'])
    const r = abandonLine({ git, gh: fakeGh().gh, log: () => {}, version: '0.3.30' })
    assert.equal(r.done, true)
    const marker = git(['ls-remote', '--heads', 'origin', 'refs/heads/release-abandoned/0.3.30']).split('\t')[0]
    assert.equal(marker, git(['rev-parse', 'v0.3.30^{commit}']).trim())
  })
})

test('#4661 放棄只推成 linux-v 或 android-v 的版號：分支留著、留下放棄的記號', () => {
  withRepo({}, ({ git }) => {
    for (const tag of ['linux-v0.3.30', 'android-v0.3.31']) {
      const v = tag.split('v').pop()
      git(['push', '--quiet', 'origin', `HEAD:refs/heads/release/${v}`])
      git(['tag', tag])
      git(['push', '--quiet', 'origin', tag])
      const r = abandonLine({ git, gh: fakeGh().gh, log: () => {}, version: v })
      assert.equal(r.done, true)
      assert.equal(r.deleted, false)
      assert.ok(git(['ls-remote', '--heads', 'origin', `refs/heads/release/${v}`]).trim())
      assert.ok(git(['ls-remote', '--heads', 'origin', `refs/heads/release-abandoned/${v}`]).trim())
    }
  })
})

test('#4661 全綠要嚴：Linux 建置沒跑過的提交不能當起點', () => {
  withRepo({}, ({ git }) => {
    const { code, logs } = start(git, fakeGh({ noLinux: true }).gh, ['--release-line'])
    assert.equal(code, 0)
    assert.match(logs, /ASN Linux 建置」在這個提交上沒有跑過/)
    assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim(), '')
  })
})

const manyOpen = count => Array.from({ length: count }, (_, i) => ({ number: i + 1, headRefName: `fix/${i}`, isCrossRepository: false }))

test('#4661 開線：開著的 PR 滿上限當沒讀完，不開線；少一張照開', () => {
  for (const [count, opened] of [[100, false], [99, true]]) {
    withRepo({}, ({ git }) => {
      const { gh } = fakeGh({ open: manyOpen(count) })
      const { code, logs } = start(git, gh, ['--release-line'])
      assert.equal(code, 0, logs)
      assert.equal(/開著的 PR 剛好 100 張/.test(logs), !opened, logs)
      assert.equal(git(['ls-remote', '--heads', 'origin', 'refs/heads/release/0.3.30']).trim() !== '', opened)
    })
  }
})

test('#4661 開線：中間被放棄的版號自動補一段「沒有上架」，更新說明不跳號', () => {
  withRepo({ tags: ['v0.3.30', 'android-v0.3.30', 'linux-v0.3.30'] }, ({ git }) => {
    assert.equal(abandonLine({ git, gh: fakeGh().gh, log: () => {}, version: '0.3.30' }).done, true)
    const { code, logs } = start(git, fakeGh({ published: ['v0.3.29'] }).gh, ['--release-line'])
    assert.equal(code, 0, logs)
    git(['fetch', '--quiet', 'origin', 'release/0.3.31'])
    const changelog = git(['show', 'FETCH_HEAD:app/CHANGELOG.md'])
    assert.match(changelog, /## 0\.3\.31（2026-12-16）\n[^#]*\n## 0\.3\.30（2026-12-16）\n- 這一版沒有上架，內容併入 0\.3\.31\n\n## 0\.3\.29/)
    const versions = [...changelog.matchAll(/^## (\d+\.\d+\.\d+)/gm)].map(m => m[1])
    assert.deepEqual(versions.slice(0, 3), ['0.3.31', '0.3.30', '0.3.29'])
  })
})

test('#4661 開線：沒跳號時更新說明不多一段；跳兩號補兩段；跨次版號或底稿已有那一段不補', () => {
  assert.deepEqual(skippedVersions('0.3.29', '0.3.30'), [])
  assert.deepEqual(skippedVersions('0.3.29', '0.3.32'), ['0.3.30', '0.3.31'])
  assert.deepEqual(skippedVersions('0.3.29', '0.4.0'), [])
  withRepo({}, ({ git, work }) => {
    const base = git(['show', 'HEAD:app/CHANGELOG.md'])
    const run = (published, version, text) => {
      writeRelease(work, { version, date: '2026-12-17', lines: ['修正：新的一條'], base: text, published })
      return fs.readFileSync(path.join(work, 'app/CHANGELOG.md'), 'utf8')
    }
    const two = run('0.3.29', '0.3.32', base)
    assert.deepEqual([...two.matchAll(/^## (\d+\.\d+\.\d+)/gm)].map(m => m[1]).slice(0, 4), ['0.3.32', '0.3.31', '0.3.30', '0.3.29'])
    assert.equal(two.split(SKIPPED_NOTE('0.3.32')).length - 1, 2)
    const none = run('0.3.29', '0.3.30', base)
    assert.doesNotMatch(none, /沒有上架/)
    const hand = run('0.3.29', '0.3.31', base.replace('## ', '## 0.3.30（2026-12-16）\n- 修正：人手補的\n\n## '))
    assert.match(hand, /人手補的/)
    assert.doesNotMatch(hand, /沒有上架/)
  })
})
