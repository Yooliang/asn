import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildPreview } from '../../../site_demo/build.mjs'
import { RELEASES_SHOWN, readRealRelease, withRealRelease } from '../../../site_demo/lib/real-release.mjs'
import { VERSION_TOKEN } from '../../../site_demo/lib/screens.mjs'
import { GENERIC_FORBIDDEN, findForbidden, replaceOffsiteUrls } from '../../../build/lib/scan-names.mjs'
import { stageSource } from '../../../build/lib/stage-source.mjs'
import { buildLogView, parseChangelog } from '../../ui/lib/update/changelog.mjs'
import { sortReleases } from '../../ui/lib/update/releases.mjs'

const repo = path.resolve(import.meta.dirname, '../../..')
const realVersion = JSON.parse(fs.readFileSync(path.join(repo, 'app', 'package.json'), 'utf8')).version
const realChangelog = fs.readFileSync(path.join(repo, 'app', 'CHANGELOG.md'), 'utf8')

const built = async t => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-version-'))
  t.after(() => fs.rmSync(out, { recursive: true, force: true }))
  const dist = path.join(out, 'dist')
  await buildPreview({ out: dist, prep: false, names: { renames: [], forbidden: GENERIC_FORBIDDEN }, log: () => {} })
  return dist
}

const tableOf = file => JSON.parse(fs.readFileSync(file, 'utf8').match(/^\s*const T = (.*);$/m)[1])

test('#5866 預覽站每個狀態的版本號都是 app/package.json 的真版本，更新記錄是 app/CHANGELOG.md 最新幾筆', async t => {
  const dist = await built(t)
  const dir = path.join(dist, 'app', 'fake')
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.js'))
  assert.ok(files.length > 30)
  const want = parseChangelog(realChangelog).slice(0, RELEASES_SHOWN)
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8')
    assert.ok(!text.includes('0.3.17') && !text.includes(VERSION_TOKEN), `${f} 還有寫死的版本號或沒換掉的記號`)
    const table = tableOf(path.join(dir, f))
    assert.equal(table.startup_info.version, realVersion, f)
    assert.deepEqual(table.site_releases, want, f)
  }
  const asn = files.flatMap(f => (tableOf(path.join(dir, f)).relay_list?.members ?? []).flatMap(m => (m.asn ?? []).map(x => x.version)))
  assert.ok(asn.length > 0, '設備詳情那幾格要有 ASN 版本')
  assert.deepEqual([...new Set(asn)], [realVersion], '設備詳情那台的 ASN 版本也是真版本')
})

test('#5866 走真的更新頁邏輯：假的記錄整理後，目前版本標 current 排在最上面，後面接舊版', () => {
  const rows = parseChangelog(realChangelog).slice(0, RELEASES_SHOWN)
  const entries = sortReleases(rows)
  assert.equal(entries.length, rows.length)
  const view = buildLogView({ entries, current: realVersion })
  assert.equal(view[0].version, realVersion)
  assert.equal(view[0].tag, 'current')
  assert.ok(view[0].lines.length > 0 && view.length > 5)
})

test('#5866 更新記錄裡的站外網址在預覽站會被換成 example.com，換完仍通過公開前的檢查', () => {
  const table = withRealRelease({ startup_info: { version: '0.0.0' } }, { version: '9.9.9', releases: [{ version: '9.9.9', date: '2026-12-22', lines: ['改善：說明見 https://github.com/someone/repo/issues/1 與 https://example.org/x', '修正：信箱 dev@real-company.test 與路徑 C:\\Users\\xiaoliang\\asn'] }] })
  const scrubbed = replaceOffsiteUrls(JSON.stringify(table))
  assert.ok(!scrubbed.includes('github.com'))
  assert.ok(scrubbed.includes('https://example.com'))
  assert.ok(findForbidden(scrubbed, GENERIC_FORBIDDEN).length > 0, '信箱與本機路徑照樣會被公開檢查擋下，建置不會悄悄放行')
})

test('#5866 版本號只有 app/package.json 一個來源：版本或記錄讀不到、格式不對，建置直接報錯', () => {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-version-src-'))
  const put = (pkg, log) => {
    fs.mkdirSync(path.join(staging, 'app'), { recursive: true })
    fs.writeFileSync(path.join(staging, 'app', 'package.json'), JSON.stringify({ version: pkg }))
    fs.writeFileSync(path.join(staging, 'app', 'CHANGELOG.md'), log)
  }
  try {
    put('1.2.3', '## 1.2.3（2026-01-01）\n- 改善：甲\n')
    assert.deepEqual(readRealRelease({ staging, parseChangelog }), { version: '1.2.3', releases: [{ version: '1.2.3', date: '2026-01-01', lines: ['改善：甲'] }] })
    put('一點二', '## 1.2.3（2026-01-01）\n- 改善：甲\n')
    assert.throws(() => readRealRelease({ staging, parseChangelog }), /版本號格式不對/)
    put('1.2.3', '沒有任何段落')
    assert.throws(() => readRealRelease({ staging, parseChangelog }), /讀不到任何一段/)
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
  for (const rel of ['screens.mjs', 'real-release.mjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(repo, 'site_demo', 'lib', rel), 'utf8'), /version: '\d/, `${rel} 不准自己寫版本號`)
  }
})

test('#5866 建置帶入的來源要有更新記錄', t => {
  const into = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-web-stage-'))
  t.after(() => fs.rmSync(into, { recursive: true, force: true }))
  stageSource({ repo, ref: '', into })
  assert.equal(fs.readFileSync(path.join(into, 'app', 'CHANGELOG.md'), 'utf8'), realChangelog)
})
