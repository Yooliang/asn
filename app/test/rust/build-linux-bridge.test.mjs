import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { parseArgs, resolvePaths, buildArgs, verifyElf, archOf, sha256, DEFAULT_TARGET } from '../../../build/build-linux-bridge.mjs'

test('參數預設與覆寫', () => {
  assert.deepEqual(parseArgs([]), { target: DEFAULT_TARGET, skipBuild: false, targetDir: null })
  const o = parseArgs(['--skip-build', '--target', 'x86_64-unknown-linux-gnu.2.17', '--target-dir', 'X'])
  assert.equal(o.skipBuild, true)
  assert.equal(o.target, 'x86_64-unknown-linux-gnu.2.17')
  assert.equal(o.targetDir, 'X')
  assert.throws(() => parseArgs(['--nope']))
  assert.throws(() => parseArgs(['--target']))
})

test('路徑組法：環境變數與預設', () => {
  const root = path.resolve('/r')
  const d = resolvePaths({ env: {}, root })
  assert.equal(d.out, path.join(root, 'src-tauri', 'target', 'linux', 'asn-bridge'))
  assert.equal(d.built, path.join(root, 'src-tauri', 'target', DEFAULT_TARGET, 'release', 'asn-bridge'))
  const e = resolvePaths({ env: { CARGO_TARGET_DIR: '/t' }, root })
  assert.equal(e.built, path.join(path.resolve('/t'), DEFAULT_TARGET, 'release', 'asn-bridge'))
  assert.equal(e.out, d.out)
})

test('建置參數含無視窗旗標與目標', () => {
  const a = buildArgs({ manifest: 'm', target: 't' })
  assert.deepEqual(a.slice(0, 1), ['zigbuild'])
  assert.ok(a.includes('--no-default-features'))
  assert.ok(a.includes('--locked'), '照 Cargo.lock 建，不在建置時改版本（#2863）')
  assert.equal(a[a.indexOf('--target') + 1], 't')
  // #2863：指令列跟橋一起發、一起更新
  assert.deepEqual(a.filter((_, i) => a[i - 1] === '--bin'), ['asn-bridge', 'asn-cli'])
  assert.deepEqual(resolvePaths({ target: 'aarch64-unknown-linux-musl' }).files.map(f => path.basename(f.out)), ['asn-bridge-aarch64', 'asn-cli-aarch64'])
})

function fakeElf({ machine = 62, types = [1, 1], extra = '' } = {}) {
  const phoff = 64, ent = 56
  const b = Buffer.alloc(phoff + ent * types.length + 64)
  b.writeUInt32BE(0x7f454c46, 0); b[4] = 2; b[5] = 1
  b.writeUInt16LE(machine, 18)
  b.writeBigUInt64LE(BigInt(phoff), 32)
  b.writeUInt16LE(ent, 54); b.writeUInt16LE(types.length, 56)
  types.forEach((t, i) => b.writeUInt32LE(t, phoff + i * ent))
  return Buffer.concat([b, Buffer.from(extra)])
}

test('ELF 驗證', () => {
  assert.equal(verifyElf(fakeElf()).ok, true)
  assert.equal(verifyElf(Buffer.from('MZ')).ok, false)
  assert.equal(verifyElf(fakeElf({ machine: 183 })).ok, false)
  assert.equal(verifyElf(fakeElf({ types: [1, 3] })).info.hasInterp, true)
  assert.equal(verifyElf(fakeElf({ types: [1, 2] })).ok, false)
  assert.equal(verifyElf(fakeElf({ extra: 'libwebkit2gtk' })).ok, false)
})

test('#2863 aarch64：機器型別跟著目標架構檢查，產物另名、不蓋掉 x86_64 的', () => {
  assert.equal(archOf('aarch64-unknown-linux-musl'), 'aarch64')
  assert.equal(archOf(DEFAULT_TARGET), 'x86_64')
  assert.throws(() => archOf('riscv64gc-unknown-linux-musl'), /不認得的架構/)
  assert.equal(verifyElf(fakeElf({ machine: 183 }), 'aarch64').ok, true)
  assert.match(verifyElf(fakeElf({ machine: 62 }), 'aarch64').problems.join(), /機器型別不是 aarch64/)
  const root = path.resolve('/r')
  const p = resolvePaths({ target: 'aarch64-unknown-linux-musl', env: {}, root })
  assert.equal(p.out, path.join(root, 'src-tauri', 'target', 'linux', 'asn-bridge-aarch64'))
})

test('#2863 程式自己的 libssl 白話訊息與 ring 的署名不算連到 libssl；soname 與 OpenSSL 版本字串照擋', () => {
  // 取自實際編出的 asn-bridge
  const real = 'error while loading shared libraries: libssl缺少系統函式庫 libssl，請用套件管理員安裝後再試 chacha20 for armv8, cryptogams by <appro@openssl.org>'
  assert.deepEqual(verifyElf(fakeElf({ extra: real })).problems, [])
  assert.deepEqual(verifyElf(fakeElf({ extra: 'libssl.so.3' })).info.forbidden, ['libssl'])
  assert.deepEqual(verifyElf(fakeElf({ extra: 'OpenSSL 3.0.13 30 Jan 2024' })).info.forbidden, ['libssl'])
})

test('sha256', () => {
  assert.equal(sha256(Buffer.from('')), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
})

test('視窗函式庫字串：真的函式庫名與符號名照擋', () => {
  for (const extra of ['\0libgtk-3.so.0\0', '\0libwebkit2gtk-4.1.so.0\0', '\0gtk_init\0', '\0webkit_web_view_new\0', '\0libsoup-3.0.so.0\0']) {
    assert.equal(verifyElf(fakeElf({ extra })).ok, false, extra)
  }
})

test('機器碼或資料裡剛好湊成 g t k 的三個位元組（前後不是可印字元）不擋', () => {
  const raw = [0x67, 0x74, 0x6b]
  for (const around of [[0, 0], [0x90, 0xc3], [0x01, 0xff], [0x00, 0x7f]]) {
    const extra = Buffer.from([...around.slice(0, 1), ...raw, ...around.slice(1)])
    assert.deepEqual(verifyElf(fakeElf({ extra: extra.toString('latin1') })).problems, [], `前後 ${around}`)
  }
  assert.deepEqual(verifyElf(fakeElf({ extra: Buffer.from([0x47, 0x54, 0x4b]).toString('latin1') })).problems, [], '大寫也一樣')
})

test('#8424 環境變數名被寫進指令裡的片段不算連到 GTK；函式符號照擋', () => {
  for (const extra of ['\0GTK_THEMH\0', '\0GTK_THEME\0', '\0GTK_THEME_VARIANT\0', '\0gtk_themh\0']) {
    assert.deepEqual(verifyElf(fakeElf({ extra })).problems, [], extra)
  }
  for (const extra of ['\0gtk_widget_show\0', '\0gtk_init\0', '\0gtk_main\0', '\0libgtk-3.so.0\0', '\0/usr/lib/GTK-3.0\0']) {
    assert.deepEqual(verifyElf(fakeElf({ extra })).info.forbidden, ['gtk'], extra)
  }
})
