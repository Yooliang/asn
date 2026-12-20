import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SiteFilesError } from '../../../release/site_files.mjs'
import { pickDesktop, pickLinux, generateSite, diffFiles, parseArgs, run } from '../../../release/site_generate.mjs'

const root = new URL('../../../', import.meta.url)
const exe = v => [`ASN_${v}_x64-setup.exe`, `ASN_${v}_x64-setup.exe.sig`]
const lin = v => [`ASN_${v}_amd64.AppImage`, `ASN_${v}_amd64.AppImage.sig`, `ASN_${v}_amd64.deb`]
const rel = (v, names, extra = {}) => ({ tag_name: `v${v}`, draft: false, prerelease: false, published_at: `2026-12-0${v.length % 9 + 1}T01:02:03Z`, assets: names.map(name => ({ name, size: 10 })), ...extra })
const SIG = { exe: 'EXE-SIG-TEXT', appimage: 'APPIMAGE-SIG-TEXT' }
const readSig = async (v, name) => (name.endsWith('.AppImage.sig') ? `${SIG.appimage}\n` : `${SIG.exe}\n`)
const CHANGELOGS = { '0.3.5': '# 更新紀錄\n\n## 0.3.5\n\n- 改善：新的一段\n\n## 0.3.4\n\n- 舊的一段\n', '0.3.4': '## 0.3.4\n\n- 舊的一段\n' }
const changelogFor = async v => CHANGELOGS[v]
const HTML = '<html>\r\n<section id="download">\r\n<a class="btn" href="https://myasn.app/update/ASN_0.3.0_x64-setup.exe">下載 Windows 版</a>\r\n</section>\r\n</html>\r\n'
const HTML_LINUX = HTML.replace('下載 Windows 版</a>', '下載 Windows 版</a>\n<p><a href="https://myasn.app/update/ASN_0.3.0_amd64.AppImage">a</a><a href="https://myasn.app/update/ASN_0.3.0_amd64.deb">d</a></p>')

test('pickDesktop 略過草稿、預發版、缺簽章、非 v 標籤，選最大版本', () => {
  const releases = [
    rel('0.3.9', exe('0.3.9'), { draft: true }),
    rel('0.3.8', exe('0.3.8'), { prerelease: true }),
    rel('0.3.7', [exe('0.3.7')[0]]),
    rel('0.3.6', exe('0.3.6'), { tag_name: 'linux-v0.3.6' }),
    rel('0.3.4', exe('0.3.4')),
    rel('0.3.5', exe('0.3.5'), { published_at: '2026-12-10T00:00:00Z' }),
  ]
  assert.deepEqual(pickDesktop(releases), { version: '0.3.5', publishedAt: '2026-12-10T00:00:00Z' })
  assert.equal(pickDesktop([rel('0.3.10', exe('0.3.10')), rel('0.3.9', exe('0.3.9'))]).version, '0.3.10')
})

test('pickDesktop 一個都沒有就丟錯', () => {
  assert.throws(() => pickDesktop([rel('0.3.9', exe('0.3.9'), { draft: true }), rel('0.3.8', [])]), SiteFilesError)
  assert.throws(() => pickDesktop([]), SiteFilesError)
})

test('pickLinux 要三個檔齊，可以比電腦版舊，沒有就回 null', () => {
  const releases = [rel('0.3.5', exe('0.3.5')), rel('0.3.4', [...exe('0.3.4'), ...lin('0.3.4')])]
  assert.deepEqual(pickLinux(releases), { version: '0.3.4' })
  assert.equal(pickLinux([rel('0.3.5', [...exe('0.3.5'), ...lin('0.3.5').slice(0, 2)])]), null)
  assert.equal(pickLinux([rel('0.3.5', lin('0.3.5'), { draft: true })]), null)
  assert.equal(pickLinux([rel('0.3.5', lin('0.3.5'), { tag_name: 'linux-v0.3.5' })]), null)
  assert.deepEqual(pickLinux([rel('0.3.5', [...exe('0.3.5'), ...lin('0.3.5')]), rel('0.3.4', lin('0.3.4'))]), { version: '0.3.5' })
})

test('generateSite：Linux 同版時 latest.json 含 linux-x86_64，首頁連結都是這一版', async () => {
  const releases = [rel('0.3.5', [...exe('0.3.5'), ...lin('0.3.5')], { published_at: '2026-12-10T00:00:00Z' })]
  const out = await generateSite({ releases, readSig, changelogFor, indexHtml: HTML })
  const latest = JSON.parse(out.latestText)
  assert.equal(out.version, '0.3.5')
  assert.equal(out.linuxVersion, '0.3.5')
  assert.equal(latest.notes, '- 改善：新的一段')
  assert.equal(latest.pub_date, '2026-12-10T00:00:00.000Z')
  assert.equal(latest.platforms['windows-x86_64'].signature, SIG.exe)
  assert.deepEqual(latest.platforms['linux-x86_64'], { signature: SIG.appimage, url: 'https://myasn.app/update/ASN_0.3.5_amd64.AppImage' })
  assert.ok(out.latestText.endsWith('}\n'))
  assert.ok(!out.indexText.includes('\r'))
  assert.ok(out.indexText.includes('href="https://myasn.app/update/ASN_0.3.5_x64-setup.exe"'))
  assert.ok(out.indexText.includes('href="https://myasn.app/update/ASN_0.3.5_amd64.AppImage"'))
  assert.ok(out.indexText.includes('href="https://myasn.app/update/ASN_0.3.5_amd64.deb"'))
})

test('generateSite：Linux 較舊時 latest.json 只有 windows，首頁 Linux 連結是舊版', async () => {
  const releases = [rel('0.3.5', exe('0.3.5')), rel('0.3.4', [...exe('0.3.4'), ...lin('0.3.4')])]
  const out = await generateSite({ releases, readSig, changelogFor, indexHtml: HTML_LINUX })
  assert.equal(out.linuxVersion, '0.3.4')
  assert.deepEqual(Object.keys(JSON.parse(out.latestText).platforms), ['windows-x86_64'])
  assert.ok(out.indexText.includes('ASN_0.3.5_x64-setup.exe'))
  assert.ok(out.indexText.includes('ASN_0.3.4_amd64.AppImage'))
  assert.ok(out.indexText.includes('ASN_0.3.4_amd64.deb'))
  assert.ok(!out.indexText.includes('ASN_0.3.0_'))
})

test('generateSite：沒有任何 Linux 版時首頁不加 Linux 連結', async () => {
  const out = await generateSite({ releases: [rel('0.3.5', exe('0.3.5'))], readSig, changelogFor, indexHtml: HTML })
  assert.equal(out.linuxVersion, null)
  assert.ok(!out.indexText.includes('amd64'))
})

test('generateSite：更新說明取該版標籤的 CHANGELOG 第一段', async () => {
  const asked = []
  const out = await generateSite({ releases: [rel('0.3.4', exe('0.3.4'))], readSig, changelogFor: async v => { asked.push(v); return CHANGELOGS[v] }, indexHtml: HTML })
  assert.deepEqual(asked, ['0.3.4'])
  assert.equal(JSON.parse(out.latestText).notes, '- 舊的一段')
})

test('generateSite：簽章對不上丟錯', async () => {
  await assert.rejects(generateSite({ releases: [rel('0.3.5', exe('0.3.5'))], readSig: async () => '   ', changelogFor, indexHtml: HTML }), /簽章是空的/)
  await assert.rejects(generateSite({ releases: [rel('0.3.5', exe('0.3.5'))], readSig: async () => ' LEADING-SPACE\n', changelogFor, indexHtml: HTML }), e => e instanceof SiteFilesError && /逐字相等/.test(e.message))
})

test('generateSite：首頁沒有安裝檔連結丟 SiteFilesError', async () => {
  await assert.rejects(generateSite({ releases: [rel('0.3.5', exe('0.3.5'))], readSig, changelogFor, indexHtml: '<html></html>' }), e => e instanceof SiteFilesError && /找不到安裝檔連結/.test(e.message))
})

const base = async () => generateSite({ releases: [rel('0.3.5', [...exe('0.3.5'), ...lin('0.3.5')])], readSig, changelogFor, indexHtml: HTML })

test('diffFiles：忽略 pub_date 與 CRLF 差異', async () => {
  const out = await base()
  const latest = { ...JSON.parse(out.latestText), pub_date: '2020-01-01T00:00:00.000Z' }
  const current = { currentLatest: `${JSON.stringify(latest, null, 2)}\n`, currentIndex: out.indexText.replace(/\n/g, '\r\n') }
  assert.deepEqual(diffFiles(out, current), [])
})

test('diffFiles：有差異時指出欄位與兩邊的值，長字串截斷', async () => {
  const out = await base()
  const latest = JSON.parse(out.latestText)
  latest.version = '0.3.4'
  latest.notes = 'x'.repeat(200)
  latest.platforms['windows-x86_64'].signature = 'OTHER'
  delete latest.platforms['linux-x86_64']
  const got = diffFiles(out, { currentLatest: JSON.stringify(latest), currentIndex: out.indexText.replace('0.3.5_x64', '0.3.4_x64') })
  assert.ok(got.some(m => m.includes('version') && m.includes('0.3.5') && m.includes('0.3.4')))
  assert.ok(got.some(m => m.includes('notes') && m.includes(`${'x'.repeat(80)}…`) && !m.includes('x'.repeat(81))))
  assert.ok(got.some(m => m.includes('platforms.windows-x86_64.signature') && m.includes('OTHER')))
  assert.ok(got.some(m => m.includes('platforms.linux-x86_64')))
  assert.ok(got.some(m => m.startsWith('index.html') && m.includes('ASN_0.3.4_x64')))
})

test('命令列：未知參數、缺 --site、同時給 --check 與 --write、兩個都沒給都丟錯', () => {
  assert.throws(() => parseArgs(['--site', 'a', '--check', '--x']), /不認得的參數：--x/)
  assert.throws(() => parseArgs(['--check']), /要給 --site/)
  assert.throws(() => parseArgs(['--site']), /--site 後面要有值/)
  assert.throws(() => parseArgs(['--site', 'a', '--check', '--write']), /擇一/)
  assert.throws(() => parseArgs(['--site', 'a']), /擇一/)
  assert.deepEqual(parseArgs(['--site', 'a', '--check']), { site: 'a', mode: 'check' })
  assert.deepEqual(parseArgs(['--write', '--site', 'b']), { site: 'b', mode: 'write' })
})

const fakeRun = async (mode, { online = '0.3.5', files, exists = () => true } = {}) => {
  const out = await base()
  const disk = new Map(files ?? [['s/public/update/latest.json', out.latestText], ['s/public/index.html', out.indexText]])
  disk.set('s/public/index.html', disk.get('s/public/index.html') ?? HTML)
  const logs = []
  const code = await run({ site: 's', mode }, {
    listReleases: async () => [rel('0.3.5', [...exe('0.3.5'), ...lin('0.3.5')])], readSig, changelogFor,
    fetchFn: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ version: online }) }),
    readFile: p => disk.get(p.replaceAll('\\', '/')), writeFile: (p, t) => disk.set(p.replaceAll('\\', '/'), t), exists, log: m => logs.push(m),
  })
  return { code, logs, disk }
}

test('run --check：等價回 0，有差異或版本比線上低回 1', async () => {
  const same = await fakeRun('check')
  assert.equal(same.code, 0)
  assert.deepEqual(same.logs, ['產生器與現有檔等價'])
  const diff = await fakeRun('check', { files: [['s/public/update/latest.json', '{"version":"0.3.4","platforms":{}}'], ['s/public/index.html', HTML]] })
  assert.equal(diff.code, 1)
  assert.ok(diff.logs.some(m => m.includes('version')))
  const back = await fakeRun('check', { online: '0.3.9' })
  assert.equal(back.code, 1)
  assert.ok(back.logs.some(m => m.includes('版本會倒退')))
})

test('run --write：寫入兩個檔；資料夾不存在或版本會倒退就丟錯、不寫', async () => {
  const w = await fakeRun('write', { files: [['s/public/update/latest.json', 'old'], ['s/public/index.html', HTML]] })
  assert.equal(w.code, 0)
  assert.equal(JSON.parse(w.disk.get('s/public/update/latest.json')).version, '0.3.5')
  assert.ok(w.disk.get('s/public/index.html').includes('ASN_0.3.5_x64-setup.exe'))
  await assert.rejects(fakeRun('write', { exists: () => false }), /官網資料夾不存在/)
  await assert.rejects(fakeRun('write', { online: '0.3.9', files: [['s/public/update/latest.json', 'old'], ['s/public/index.html', HTML]] }), /版本會倒退/)
})

test('對照真實現況：用 repo 內現有的 latest.json 與首頁合成 Release，產生器與現況等價', async () => {
  const currentLatest = fs.readFileSync(new URL('site_official/public/update/latest.json', root), 'utf8')
  const currentIndex = fs.readFileSync(new URL('site_official/public/index.html', root), 'utf8')
  const cur = JSON.parse(currentLatest)
  const version = cur.version
  const linuxVersion = /ASN_(\d+\.\d+\.\d+)_amd64\.AppImage/.exec(currentIndex)[1]
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const sigs = { [`ASN_${version}_x64-setup.exe.sig`]: cur.platforms['windows-x86_64'].signature, [`ASN_${linuxVersion}_amd64.AppImage.sig`]: cur.platforms['linux-x86_64']?.signature ?? 'older' }
  const releases = [rel(version, exe(version), { published_at: cur.pub_date })]
  if (linuxVersion === version) releases[0].assets.push(...lin(version).map(name => ({ name, size: 1 })))
  else releases.push(rel(linuxVersion, lin(linuxVersion)))
  const out = await generateSite({ releases, readSig: async (v, name) => sigs[name], changelogFor: async () => `## ${version}\n\n${cur.notes}\n`, indexHtml: currentIndex })
  assert.deepEqual(diffFiles(out, { currentLatest, currentIndex }), [])
  assert.equal(out.version, version)
  assert.equal(out.latestText.replace(/"pub_date": "[^"]*"/, ''), currentLatest.replace(/\r\n/g, '\n').replace(/"pub_date": "[^"]*"/, ''))
})
