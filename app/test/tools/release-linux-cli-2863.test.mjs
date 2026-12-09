// #2863 asn-cli 跟 asn-bridge 一起發：無視窗版自己更新要兩個檔都有，少一個那一版就裝不上。
// 建置、來源證明、簽章、驗簽、上傳每一關，兩個架構都要有 asn-cli（橋的同樣檢查在 release-linux-workflow-guard.test.mjs）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRIDGE_ARCHS, cliName, headlessNames } from '../../../release/linux_latest_lib.mjs'

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.github/workflows/asn-release-linux.yml')
const workflow = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')

const needed = arch => {
  const ARCH = arch.toUpperCase()
  return [
    `cp src-tauri/target/linux/${arch === 'x86_64' ? 'asn-cli' : `asn-cli-${arch}`} "$out/${cliName('${VERSION}', arch)}"`,
    `linux-in/${cliName('*', arch)}`,
    `linux-in/${cliName('*', arch)}.sig`,
    `node release/ci_verify_sig.mjs --conf app/src-tauri/tauri.conf.json --exe "linux-in/$CLI_${ARCH}" --before-sha "$BEFORE_CLI_SHA_${ARCH}"`,
  ]
}
const SHARED = [
  'got=$(src-tauri/target/linux/asn-cli --version)',
  'if [ "$got" != "asn-cli $VERSION" ]; then echo "asn-cli 的版本是「$got」，不是 $VERSION" >&2; exit 1; fi',
  '(cd "$out" && sha256sum -- asn-bridge_* asn-cli_* > SHA256SUMS.txt && cat SHA256SUMS.txt)',
  'if [ ! -s "$cli" ]; then echo "缺 $cli" >&2; exit 1; fi',
  'for cli in "$CLI_X86_64" "$CLI_AARCH64"; do',
  'node ../app/node_modules/@tauri-apps/cli/tauri.js signer sign "$cli" > /dev/null',
  'test -s "$cli.sig"',
]
const missing = text => {
  const lines = new Set(text.split('\n').map(l => l.trim()))
  return [...SHARED, ...BRIDGE_ARCHS.flatMap(needed)].filter(l => !lines.has(l))
}

test('發版流程每一關都帶著兩個架構的 asn-cli', () => {
  assert.deepEqual(missing(workflow), [])
  // 來源證明與已簽章那一包各列一次
  for (const arch of BRIDGE_ARCHS) assert.equal(workflow.split(`linux-in/${cliName('*', arch)}\n`).length - 1, 2, arch)
})

test('拿掉任何一行都抓得到', () => {
  for (const line of [...SHARED, ...BRIDGE_ARCHS.flatMap(needed)]) {
    const cut = workflow.split('\n').filter(l => l.trim() !== line).join('\n')
    assert.deepEqual(missing(cut), [line])
  }
})

test('本機與 CI 的發佈腳本要附加的檔包含兩個架構的 asn-cli', () => {
  assert.deepEqual(headlessNames('1.2.3').filter(n => n.startsWith('asn-cli_')), ['asn-cli_1.2.3_linux_x86_64', 'asn-cli_1.2.3_linux_aarch64'])
})
