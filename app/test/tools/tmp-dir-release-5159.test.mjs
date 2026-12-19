import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { withOwnTmpDir, removeOwnTmpDir } from '../../../release/tmp_dir.mjs'
import { apply, plan, siteUrl } from '../../../release/github_legacy.mjs'
import { main } from '../../../release/verify_wezterm_linux_pins.mjs'
import { withDeploySite } from '../../../release/site_to_main.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

test('#5159 自己開的暫存資料夾：成功就刪、丟錯也刪且原錯照丟', async () => {
  let seen = ''
  const out = await withOwnTmpDir('asn-5159-', null, () => {}, async dir => {
    seen = dir
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x')
    return 7
  })
  assert.equal(out, 7)
  assert.equal(fs.existsSync(seen), false)
  let seen2 = ''
  await assert.rejects(withOwnTmpDir('asn-5159-', null, () => {}, async dir => {
    seen2 = dir
    throw new Error('原本的錯')
  }), /原本的錯/)
  assert.equal(fs.existsSync(seen2), false)
})

test('#5159 刪除失敗只記一行、不蓋原錯：fn 丟錯照丟、fn 成功不丟、沒傳 log 也不丟', async t => {
  const dirs = []
  t.mock.method(fs, 'rmSync', () => { throw new Error('刪不掉') })
  const logs = []
  await assert.rejects(withOwnTmpDir('asn-5159-', null, line => logs.push(line), async dir => {
    dirs.push(dir)
    throw new Error('原本的錯')
  }), /原本的錯/)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /暫存資料夾刪不掉/)
  assert.match(logs[0], /刪不掉/)
  const out = await withOwnTmpDir('asn-5159-', null, line => logs.push(line), async dir => {
    dirs.push(dir)
    return 7
  })
  assert.equal(out, 7)
  assert.equal(logs.length, 2)
  await assert.rejects(withOwnTmpDir('asn-5159-', null, undefined, async dir => {
    dirs.push(dir)
    throw new Error('原本的錯')
  }), /原本的錯/)
  t.mock.restoreAll()
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

test('#5159 呼叫端給的資料夾不刪，裡面的檔還在', async () => {
  const given = tmpDir('asn-5159-given-')
  fs.writeFileSync(path.join(given, 'keep.txt'), 'keep')
  await withOwnTmpDir('asn-5159-', given, () => {}, async dir => assert.equal(dir, given))
  assert.equal(fs.readFileSync(path.join(given, 'keep.txt'), 'utf8'), 'keep')
})

test('#5159 github_legacy apply 沒給 tmp：自己開的用完就刪；給了不刪', async () => {
  const exe = Buffer.from('fake exe')
  const manifest = [{ version: '0.2.9', target: 'a'.repeat(40), notes: '說明', assets: [{ name: 'ASN_0.2.9_x64-setup.exe', size: exe.length, sha256: crypto.createHash('sha256').update(exe).digest('hex') }] }]
  const makeGh = captured => args => {
    if (args[1] === 'view') throw new Error('release not found')
    if (args[1] === 'create') { captured.notesDir = path.dirname(args[args.indexOf('--notes-file') + 1]); return '' }
    if (args[1] === 'upload') return ''
    throw new Error(`沒想到的指令：${args.join(' ')}`)
  }
  const fetchFn = async url => url === siteUrl('ASN_0.2.9_x64-setup.exe')
    ? { ok: true, status: 200, arrayBuffer: async () => exe.buffer.slice(exe.byteOffset, exe.byteOffset + exe.length) }
    : { ok: false, status: 404 }
  const captured = {}
  const gh = makeGh(captured)
  await apply(plan(manifest, gh), { gh, fetchFn })
  assert.ok(captured.notesDir.startsWith(path.join(os.tmpdir(), 'asn-legacy-')), captured.notesDir)
  assert.equal(fs.existsSync(captured.notesDir), false)
  const given = tmpDir('asn-5159-legacy-')
  const captured2 = {}
  const gh2 = makeGh(captured2)
  await apply(plan(manifest, gh2), { gh: gh2, fetchFn, tmp: given })
  assert.equal(captured2.notesDir, given)
  assert.equal(fs.existsSync(path.join(given, 'notes-0.2.9.md')), true)
})

test('#5159 verify_wezterm 主流程沒給 dl-dir：自己開的用完就刪；給了不刪', async () => {
  const pinsDir = tmpDir('asn-5159-pins-')
  const pins = path.join(pinsDir, 'pins.json')
  fs.writeFileSync(pins, JSON.stringify({
    version: '20240203-110809-5046fc22',
    linux: { x64: { tarball: 'wezterm-20240203-110809-5046fc22-asn.1.Ubuntu22.04.tar.xz', sha256: 'a'.repeat(64), size: 3 } },
    windows_bundle: { repo: 'Yooliang/asn', signer_workflow: 'x.yml' },
  }))
  let seen = ''
  const makeIo = (plan, dlDir) => {
    seen = dlDir
    return { getFile: async () => { throw new Error('抓不到') }, fileOnDisk: async () => '', attest: async () => ({ ok: true }), tarMembers: () => ({ entries: [] }) }
  }
  const code = await main(['--pins', pins], { log: () => {}, errLog: () => {}, makeIo })
  assert.equal(code, 1)
  assert.ok(path.basename(seen).startsWith('wezterm-linux-pins-'), seen)
  assert.equal(fs.existsSync(seen), false)
  const given = tmpDir('asn-5159-dl-')
  fs.writeFileSync(path.join(given, 'keep.txt'), 'keep')
  const code2 = await main(['--pins', pins, '--dl-dir', given], { log: () => {}, errLog: () => {}, makeIo })
  assert.equal(code2, 1)
  assert.equal(seen, given)
  assert.equal(fs.readFileSync(path.join(given, 'keep.txt'), 'utf8'), 'keep')
})

test('#5159 守門：release／ci 的 mkdtemp 處數只准變少，新增沒清理的就紅', () => {
  const allowed = {
    'ci/run-root-tests.mjs': [2, '測試暫存，finally 刪'],
    'ci/run-tests-lib.mjs': [1, '測試暫存，finally 刪'],
    'release/backend_auto.mjs': [1, 'finally 刪'],
    'release/github_legacy.mjs': [1, '自己開的 tmp 底下的 f- 子資料夾，上傳後逐個刪'],
    'release/github_release.mjs': [1, 'publishIn 草稿比對的 dl- 子資料夾，finally 逐個刪'],
    'release/line_merge_back.mjs': [2, 'finally 刪'],
    'release/local_sign_publish.mjs': [1, 'mkTmp 注入點的真接線；呼叫端成功刪、dry-run／失敗保留並 log（#5159）'],
    'release/release_pr.mjs': [1, 'finally 刪'],
    'release/release_pr_launch.mjs': [1, 'finally 刪'],
    'release/tmp_dir.mjs': [1, '共用出口本身，finally 刪自己開的'],
  }
  const found = {}
  for (const dir of ['release', 'ci']) {
    for (const name of fs.readdirSync(path.join(root, dir))) {
      if (!name.endsWith('.mjs')) continue
      const text = fs.readFileSync(path.join(root, dir, name), 'utf8')
      const n = (text.match(/mkdtemp/g) ?? []).length
      if (n) found[`${dir}/${name}`] = n
    }
  }
  for (const [file, n] of Object.entries(found)) {
    assert.ok(allowed[file], `${file} 新增了 mkdtemp：自己開的暫存資料夾要走 release/tmp_dir.mjs 的 withOwnTmpDir，或在白名單寫理由`)
    assert.ok(n <= allowed[file][0], `${file} 的 mkdtemp 從 ${allowed[file][0]} 處變 ${n} 處：新增的要走 withOwnTmpDir（#5159）`)
  }
  for (const file of Object.keys(allowed)) assert.ok(found[file], `${file} 已沒有 mkdtemp：把白名單那一列拿掉`)
})

test('#5159 withDeploySite 的 mkTmp 資料夾：成功、run 丟錯、worktree add 失敗都不留；remove 失敗照留並記 log', async () => {
  const mk = () => tmpDir('asn-5159-wt-')
  const okGit = () => ''
  const wt1 = mk()
  const out = await withDeploySite({ git: okGit, mkTmp: () => wt1, log: () => {}, repoRoot: '/repo', base: 'release-line', sha: 'a'.repeat(40) }, async cwd => cwd)
  assert.equal(out, path.join(wt1, 'site_official'))
  assert.equal(fs.existsSync(wt1), false)
  const wt2 = mk()
  await assert.rejects(withDeploySite({ git: okGit, mkTmp: () => wt2, log: () => {}, repoRoot: '/repo', base: 'release-line', sha: 'a'.repeat(40) }, async () => { throw new Error('部署炸了') }), /部署炸了/)
  assert.equal(fs.existsSync(wt2), false)
  const wt3 = mk()
  const logs3 = []
  const addFailGit = args => { if (args[1] === 'add') throw new Error('add 炸了'); return '' }
  await assert.rejects(withDeploySite({ git: addFailGit, mkTmp: () => wt3, log: line => logs3.push(line), repoRoot: '/repo', base: 'release-line', sha: 'a'.repeat(40) }, async () => {}), /add 炸了/)
  assert.equal(fs.existsSync(wt3), false)
  assert.deepEqual(logs3, [])
  const wt4 = mk()
  const logs4 = []
  const removeFailGit = args => { if (args[1] === 'remove') throw new Error('remove 炸了'); return '' }
  await withDeploySite({ git: removeFailGit, mkTmp: () => wt4, log: line => logs4.push(line), repoRoot: '/repo', base: 'release-line', sha: 'a'.repeat(40) }, async () => {})
  assert.equal(fs.existsSync(wt4), true)
  assert.match(logs4.join('\n'), /暫存 worktree 沒清掉/)
  fs.rmSync(wt4, { recursive: true, force: true })
})

test('#5159 removeOwnTmpDir：刪自己開的、空值安全、刪除失敗只記一行不丟、log 丟錯也不丟', t => {
  const dir = tmpDir('asn-5159-rm-')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x')
  removeOwnTmpDir(dir, () => {})
  assert.equal(fs.existsSync(dir), false)
  removeOwnTmpDir(null, () => {})
  removeOwnTmpDir(undefined)
  const dir2 = tmpDir('asn-5159-rm2-')
  t.mock.method(fs, 'rmSync', () => { throw new Error('刪不掉') })
  const logs = []
  removeOwnTmpDir(dir2, line => logs.push(line))
  assert.equal(logs.length, 1)
  assert.match(logs[0], /暫存資料夾刪不掉/)
  removeOwnTmpDir(dir2, () => { throw new Error('log 炸了') })
  t.mock.restoreAll()
  fs.rmSync(dir2, { recursive: true, force: true })
})
