import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { asnVersion, buildAll, versionProblems } from '../build.mjs'
import { FILES, writeVersions } from '../../../release/release-tag.mjs'
import { encodeAsnVersion, skillVersionInfo } from '../../../site_official/make-skill-version.mjs'
import { blocks, pollSource, repoDir, skillDir } from './_helpers.mjs'

const museSource = () => fs.readFileSync(path.join(repoDir, 'plugins/muse/asn.py'), 'utf8')

const read = rel => fs.readFileSync(path.join(repoDir, rel), 'utf8')
const templateTexts = () => ({ recv: blocks()['recv.mjs'], poll: pollSource(), muse: museSource() })
const packageVersion = () => JSON.parse(read('app/package.json')).version

test('文件版本就是範本寫的主版號：三處範本一致、版本檔照它產生、不比目前主版號新', () => {
  const asn = asnVersion()
  assert.deepEqual(versionProblems(templateTexts(), packageVersion()), [])
  const saved = JSON.parse(fs.readFileSync(path.join(skillDir, 'version.json'), 'utf8'))
  assert.equal(saved.asn, asn)
  assert.equal(saved.version, encodeAsnVersion(asn))
})

test('範本主版號不一致或比目前主版號新時，守門講得出來', () => {
  const t = templateTexts()
  assert.deepEqual(versionProblems(t, '99.0.0'), [])
  assert.match(versionProblems({ ...t, poll: t.poll.replace(/ASN_VERSION = "[0-9.]+"/, 'ASN_VERSION = "0.1.0"') }, '99.0.0')[0], /三處範本的主版號要一致/)
  assert.match(versionProblems(t, '0.0.1')[0], /比目前主版號/)
  assert.match(versionProblems({ ...t, muse: '' }, '99.0.0')[0], /讀不到範本裡的主版號/)
})

test('發版改主版號（用發版腳本真正改版號的函式）：範本、文件與版本檔不用跟著動，守門仍綠', () => {
  const texts = Object.fromEntries(Object.entries(FILES).map(([k, rel]) => [k, read(rel)]))
  const before = buildAll()
  const [major, minor, patch] = packageVersion().split('.').map(Number)
  for (const next of [`${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0`, `${major + 1}.0.0`]) {
    const bumped = writeVersions(texts, next)
    assert.equal(JSON.parse(bumped.packageJson).version, next)
    assert.deepEqual(versionProblems(templateTexts(), JSON.parse(bumped.packageJson).version), [], next)
    assert.deepEqual(buildAll(), before, next)
  }
  assert.equal(Object.values(FILES).some(f => f.startsWith('plugins/cloud-agent') || f.startsWith('site_official') || f.startsWith('plugins/muse')), false)
})

test('換了主版號重產：文件檔頭、版本行與版本檔的整數與主版號欄一起變', () => {
  const a = buildAll(undefined, '0.3.52')
  const b = buildAll(undefined, '0.4.1')
  assert.match(b.md, /^version: 0\.4\.1$/m)
  assert.match(b.md, /\*\*版本：0\.4\.1　/)
  assert.deepEqual(JSON.parse(b.versionJson), { version: 4001, asn: '0.4.1', sha256: JSON.parse(b.versionJson).sha256 })
  assert.notEqual(a.versionJson, b.versionJson)
  assert.doesNotMatch(b.md, /\{\{主版號\}\}/)
})

test('主版號換算成整數：比舊的第 29 版大、跨版仍遞增、次版與修版不能超過 999', () => {
  assert.equal(encodeAsnVersion('0.3.52'), 3052)
  const order = ['0.3.52', '0.3.53', '0.4.0', '0.10.0', '1.0.0'].map(encodeAsnVersion)
  assert.deepEqual([...order].sort((x, y) => x - y), order)
  assert.ok(order.every(Number.isInteger))
  assert.throws(() => encodeAsnVersion('0.1000.0'))
  assert.throws(() => encodeAsnVersion('0.3.1000'))
  assert.throws(() => encodeAsnVersion('0.0.5'))
  assert.throws(() => encodeAsnVersion('0.3'))
})

test('檔頭還是舊的整數版次時照舊讀：線上還沒換新文件的那段時間核對不壞', () => {
  const info = skillVersionInfo('---\nversion: 29\n---\n內容\n')
  assert.equal(info.version, 29)
  assert.equal('asn' in info, false)
  assert.throws(() => skillVersionInfo('---\nname: x\n---\n'))
})

test('#6219 每週重讀能讓舊版代理升級：舊版記下的版本都比現在小；主版號沒變但連線層改了，雜湊會不同，文件叫代理兩個都比', () => {
  const { md, versionJson } = buildAll()
  const now = JSON.parse(versionJson)
  for (const old of [29, ...['0.3.52', '0.3.53', '0.4.13'].map(encodeAsnVersion)]) assert.ok(now.version > old, String(old))
  const next = skillVersionInfo(md.replace(/^export const LINK_VERSION = (\d+)$/m, (_, v) => `export const LINK_VERSION = ${Number(v) + 1}`))
  assert.equal(next.version, now.version)
  assert.notEqual(next.sha256, now.sha256)
  assert.match(md, /每週重新讀一次這個網址/)
  assert.match(md, /`version`（整數）比你手上記的大，或 `version` 一樣但 `sha256` 和你記的不同/)
})
