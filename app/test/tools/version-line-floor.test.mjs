import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { main } from '../../../release/release_pr.mjs'
import { FILES, PINS_PATH, releaseTag, WEZTERM_WORKFLOW } from '../../../release/release-tag.mjs'
import { LINE_FLOOR, loadFloor, nextVersion } from '../../../release/version_line.mjs'
import { versionFiles, withRepo } from '../helpers/release-line-repo.mjs'
import { createGh } from '../helpers/release-line-tag-rig.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const floorFile = content => {
  const file = path.join(tmpDir('version-line-'), 'version-line.json')
  fs.writeFileSync(file, content)
  return file
}

test('#5654 版本線下限：低於下限從下限的下一版發起，到了下限之後每次加一', () => {
  for (const [current, next] of [['0.3.55', '0.4.1'], ['0.3.99', '0.4.1'], ['0.4.0', '0.4.1'], ['0.4.1', '0.4.2'], ['0.5.3', '0.5.4']]) {
    assert.equal(nextVersion(current, '0.4.0'), next, current)
  }
  assert.equal(nextVersion('0.4.9', '0.5.0'), '0.5.1')
  assert.equal(nextVersion('0.3.55'), nextVersion('0.3.55', LINE_FLOOR))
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

test('#5654 開發版線：最新標籤低於下限時開 0.4.1，之後照常加一', () => {
  assert.match(openPlan('0.3.55'), /版號：0\.3\.55 → 0\.4\.1/)
  assert.match(openPlan('0.4.1'), /版號：0\.4\.1 → 0\.4\.2/)
  assert.match(openPlan('0.3.55', { floor: '0.0.0' }), /版號：0\.3\.55 → 0\.3\.56/)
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
  assert.match(bump.stdout, /0\.3\.55 → 0\.4\.1/)
  assert.match(fs.readFileSync(path.join(tree, 'app/package.json'), 'utf8'), /"version": "0\.4\.1"/)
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

test('#5654 手動打標籤：版本低於下限時接 0.4.1，擋下 0.3.56 與 0.4.0', async () => {
  const good = await tagAt('0.3.55', '0.4.1')
  assert.equal(good.ok, true, good.text)
  assert.match(good.text, /新版號：0\.3\.55 → 0\.4\.1/)
  for (const version of ['0.3.56', '0.4.0']) {
    const bad = await tagAt('0.3.55', version)
    assert.equal(bad.ok, false, version)
    assert.match(bad.text, /版號要正好是 0\.4\.1（目前版號 0\.3\.55，低於版本線下限 0\.4\.0，從下限算起）/)
  }
  const skipped = await tagAt('0.3.55', '0.4.5', { allowSkip: true })
  assert.equal(skipped.ok, true, skipped.text)
})

test('#5654 手動打標籤：到了下限之後照舊只收加一', async () => {
  assert.equal((await tagAt('0.4.1', '0.4.2')).ok, true)
  const bad = await tagAt('0.4.1', '0.4.3')
  assert.equal(bad.ok, false)
  assert.match(bad.text, /版號要正好是 0\.4\.2（目前版號 0\.4\.1，加一）/)
})
