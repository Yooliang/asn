import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { abandonLine, main, SKIPPED_NOTE, skippedVersions } from '../../../release/release_pr.mjs'
import { FILES, PINS_PATH, releaseTag, WEZTERM_WORKFLOW } from '../../../release/release-tag.mjs'
import { LINE_FLOOR, lineMilestone, loadFloor, nextVersion } from '../../../release/version_line.mjs'
import { parseChangelog } from '../../ui/lib/update/changelog.mjs'
import { minorsWithGaps } from '../helpers/changelog-gaps.mjs'
import { versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import { createGh } from '../helpers/release-line-tag-rig.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const floorFile = content => {
  const file = path.join(tmpDir('version-line-'), 'version-line.json')
  fs.writeFileSync(file, content)
  return file
}

const [LINE_MAJOR, LINE_MINOR] = LINE_FLOOR.split('.')
const at = patch => `${LINE_MAJOR}.${LINE_MINOR}.${patch}`
const re = v => v.replace(/\./g, '\\.')

test('#5654 版本線下限：低於下限從下限的下一版發起，到了下限之後每次加一', () => {
  for (const [current, next] of [['0.3.55', '0.4.1'], ['0.3.99', '0.4.1'], ['0.4.0', '0.4.1'], ['0.4.1', '0.4.2'], ['0.5.3', '0.5.4']]) {
    assert.equal(nextVersion(current, '0.4.0'), next, current)
  }
  assert.equal(nextVersion('0.4.9', '0.5.0'), '0.5.1')
  assert.equal(nextVersion('0.3.55'), nextVersion('0.3.55', LINE_FLOOR))
})

test('#5659 里程碑取版號與下限較大者的前兩段', () => {
  for (const [version, floor, milestone] of [['0.3.55', '0.4.0', '0.4'], ['0.4.0', '0.4.0', '0.4'], ['0.5.1', '0.4.0', '0.5'], ['0.9.2', '0.4.0', '0.9'], ['1.12.0', '0.4.0', '1.12'], ['0.3.55', '0.9.0', '0.9']]) {
    assert.equal(lineMilestone(version, floor), milestone, `${version} 配下限 ${floor}`)
  }
  assert.equal(lineMilestone(), LINE_FLOOR.split('.').slice(0, 2).join('.'))
})

test('#5654 版本線下限只從 release/version-line.json 讀', () => {
  const file = new URL('../../../release/version-line.json', import.meta.url)
  assert.equal(LINE_FLOOR, JSON.parse(fs.readFileSync(file, 'utf8')).floor)
  assert.equal(loadFloor(floorFile('{"floor":"0.5.0"}')), '0.5.0')
})

test('#5654 版本線下限不是 x.y.0 就丟錯，不拿預設值頂替', () => {
  for (const bad of ['{"floor":"0.4"}', '{"floor":"0.4.1"}', '{"floor":""}', '{"floor":4}', '{}']) {
    assert.throws(() => loadFloor(floorFile(bad)), /版本線下限要寫成 x\.y\.0/, bad)
  }
  assert.throws(() => loadFloor(floorFile('{')), SyntaxError)
})

const openPlan = (latest, deps = {}) => {
  const tags = ['v', 'android-v', 'linux-v'].map(prefix => `${prefix}${latest}`)
  return withRepo({ tags, fileVersion: latest, changelogTop: latest }, ({ git }) => {
    const logs = []
    const log = m => logs.push(m)
    const code = main(['--release-line', '--dry-run'], { git, gh: createGh({ published: [`v${latest}`] }), log, warn: log, now: new Date('2026-12-15T20:00:00Z'), ...deps })
    assert.equal(code, 0, logs.join('\n'))
    return logs.join('\n')
  })
}

test('#5654 開發版線：最新標籤低於下限時開下限的下一版，之後照常加一', () => {
  assert.match(openPlan('0.3.55'), new RegExp(`版號：0\\.3\\.55 → ${re(at(1))}`))
  assert.match(openPlan(at(1)), new RegExp(`版號：${re(at(1))} → ${re(at(2))}`))
  assert.match(openPlan('0.3.55', { floor: '0.0.0' }), /版號：0\.3\.55 → 0\.3\.56/)
})

const logBefore04 = () => {
  const log = fs.readFileSync(new URL('../../CHANGELOG.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const text = log.slice(0, log.search(/^## /m)) + log.slice(log.search(/^## 0\.3\./m))
  return { text, top: parseChangelog(text)[0].version }
}

const openOnRealLog = ({ tagged = [], drafts = [] }, check) => {
  const { text, top } = logBefore04()
  const tags = [top, ...tagged].flatMap(v => ['v', 'android-v', 'linux-v'].map(prefix => `${prefix}${v}`))
  return withRepo({ tags, fileVersion: top, changelogTop: top, baseFiles: { 'app/CHANGELOG.md': text } }, ({ git }) => {
    for (const v of tagged) git(['push', '--quiet', 'origin', `HEAD:refs/heads/release-abandoned/${v}`])
    const logs = []
    const log = m => logs.push(m)
    const code = main(['--release-line'], { git, gh: createGh({ published: [`v${top}`], drafts }), log, warn: log, now: new Date('2026-12-15T20:00:00Z') })
    assert.equal(code, 0, logs.join('\n'))
    return check({ git, top, text: logs.join('\n') })
  })
}

const branchLog = (git, version) => {
  git(['fetch', '--quiet', 'origin', `release/${version}`])
  assert.match(git(['show', 'FETCH_HEAD:app/package.json']), new RegExp(`"version": "${version.replace(/\./g, '\\.')}"`))
  return parseChangelog(git(['show', 'FETCH_HEAD:app/CHANGELOG.md']))
}

test('#5654 真的開出下限下一版的發版線：版本檔是那一版，接在真的更新說明上不算缺版', () => {
  openOnRealLog({}, ({ git }) => {
    const versions = branchLog(git, at(1)).map(e => e.version)
    assert.equal(versions[0], at(1))
    assert.deepEqual(minorsWithGaps(versions), [])
  })
})

test('#5654 下限下一版放棄後改開再下一版：更新說明補一段沒有上架，仍不算缺版', () => {
  openOnRealLog({ tagged: [at(1)], drafts: [`v${at(1)}`] }, ({ git }) => {
    const entries = branchLog(git, at(2))
    assert.deepEqual(entries.slice(0, 2).map(e => e.version), [at(2), at(1)])
    assert.deepEqual(entries[1].lines, [SKIPPED_NOTE(at(2))])
    assert.deepEqual(minorsWithGaps(entries.map(e => e.version)), [])
  })
})

test('#5654 放棄還沒打標籤的 0.3 發版線：訊息講下一條線用下限的下一版', () => {
  openOnRealLog({}, ({ git }) => {
    git(['push', '--quiet', 'origin', 'HEAD:refs/heads/release/0.3.999'])
    const logs = []
    abandonLine({ git, gh: createGh(), log: m => logs.push(m), version: '0.3.999' })
    assert.match(logs.join('\n'), new RegExp(`版號沒用掉，下一條線用 ${re(at(1))}`))
  })
})

test('#5654 略過的版號：跨到新的次版號時從 .1 補起', () => {
  assert.deepEqual(skippedVersions('0.3.55', '0.4.1'), [])
  assert.deepEqual(skippedVersions('0.3.55', '0.4.3'), ['0.4.1', '0.4.2'])
  assert.deepEqual(skippedVersions('0.4.1', '0.4.3'), ['0.4.2'])
})

test('#5654 缺版規則：次版號可以從 .0 或 .1 起，中間缺版照樣抓得到', () => {
  assert.deepEqual(minorsWithGaps(['0.4.2', '0.4.1', '0.3.1', '0.3.0', '0.1.2']), [])
  assert.deepEqual(minorsWithGaps(['0.5.0', '0.4.3', '0.4.1']), ['0.4'])
  assert.deepEqual(minorsWithGaps(['0.4.2']), ['0.4'])
  assert.deepEqual(minorsWithGaps(['0.3.2', '0.3.1']), ['0.3'])
})

test('#5654 備援的 bump.mjs 加第三段時也從下限起算（在暫存複本裡跑）', () => {
  const tree = tmpDir('version-line-bump-')
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true })
    fs.writeFileSync(path.join(tree, rel), text)
  }
  for (const rel of ['release/bump.mjs', 'release/version_line.mjs', 'release/version-line.json', 'release/auto_publish_core.mjs', 'build/lib/root.mjs']) {
    put(rel, fs.readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8'))
  }
  for (const [rel, text] of Object.entries(versionFiles('0.3.55'))) put(rel, text)
  const bump = spawnSync(process.execPath, [path.join(tree, 'release', 'bump.mjs')], { encoding: 'utf8' })
  assert.equal(bump.status, 0, bump.stderr)
  assert.match(bump.stdout, new RegExp(`0\\.3\\.55 → ${re(at(1))}`))
  assert.match(fs.readFileSync(path.join(tree, 'app/package.json'), 'utf8'), new RegExp(`"version": "${re(at(1))}"`))
})

const tagAt = async (current, version, { allowSkip = false } = {}) => {
  const files = {
    ...versionFiles(current),
    [FILES.changelog]: `# 版本記錄\n\n## ${current}（2026-12-15）\n- 改善：舊的一條\n`,
    [PINS_PATH]: JSON.stringify({ linux_tag: 'wz-1', windows_bundle: { tag: 'wz-1' } }),
    [WEZTERM_WORKFLOW]: "env:\n  RELEASE_TAG: 'wz-1'\n",
  }
  const logs = []
  const head = 'a'.repeat(40)
  const result = await releaseTag({ version, itemsFile: 'items.json', allowSkip, dryRun: true }, {
    git: args => (args[0] === 'rev-parse' ? head : ''),
    readFile: file => (file.endsWith('items.json') ? JSON.stringify(['改善：測試條目。（#5654）']) : files[file]),
    writeFile: () => assert.fail('dry-run 不該寫檔'),
    run: () => assert.fail('dry-run 不該跑子程序'),
    rules: [{ glob: 'app/ui/**', platforms: ['desktop', 'linux', 'android'] }],
    now: () => new Date('2026-12-15T00:00:00Z'),
    log: m => logs.push(m),
  })
  return { ok: result.ok, text: logs.join('\n') }
}

test('#5654 手動打標籤：版本低於下限時接下限的下一版，擋下 0.3.56 與下限本身', async () => {
  const good = await tagAt('0.3.55', at(1))
  assert.equal(good.ok, true, good.text)
  assert.match(good.text, new RegExp(`新版號：0\\.3\\.55 → ${re(at(1))}`))
  for (const version of ['0.3.56', LINE_FLOOR]) {
    const bad = await tagAt('0.3.55', version)
    assert.equal(bad.ok, false, version)
    assert.match(bad.text, new RegExp(`版號要正好是 ${re(at(1))}（目前版號 0\\.3\\.55，低於版本線下限 ${re(LINE_FLOOR)}，從下限算起）`))
  }
  const skipped = await tagAt('0.3.55', at(5), { allowSkip: true })
  assert.equal(skipped.ok, true, skipped.text)
})

test('#5654 手動打標籤：到了下限之後照舊只收加一', async () => {
  assert.equal((await tagAt(at(1), at(2))).ok, true)
  const bad = await tagAt(at(1), at(3))
  assert.equal(bad.ok, false)
  assert.match(bad.text, new RegExp(`版號要正好是 ${re(at(2))}（目前版號 ${re(at(1))}，加一）`))
})
