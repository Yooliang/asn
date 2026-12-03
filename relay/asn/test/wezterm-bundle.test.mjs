// 內建終端機用的 WezTerm 隨 Windows 安裝檔附帶：版本固定、雜湊核對、只取 7 個檔，設定與下載腳本要一致。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  WEZTERM_FILES, WEZTERM_VERSION, WEZTERM_ZIP_SHA256, WEZTERM_ZIP_SIZE, WEZTERM_LICENSE_SHA256, WEZTERM_ZIP_URL,
  WEZTERM_BUNDLE_TAG, WEZTERM_BUNDLE_REPO, WEZTERM_SIGNER_WORKFLOW, wezTermReady, verifyAttestation, checkBytes, wezTermReleaseGuard, requireWezTermBundled,
} from '../scripts/fetch-wezterm.mjs'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { srcModule } from './helpers/rs-module.mjs'

const read = (...p) => fs.readFileSync(new URL(`../${p.join('/')}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('版本與雜湊寫死：20240203 穩定版，雜湊是 64 位十六進位', () => {
  assert.equal(WEZTERM_VERSION, '20240203-110809-5046fc22')
  assert.match(WEZTERM_ZIP_SHA256, /^[0-9a-f]{64}$/)
  assert.match(WEZTERM_LICENSE_SHA256, /^[0-9a-f]{64}$/)
})

test('Windows 附的是本 repo 自建的 release（上游同版本＋#7706），不是上游官方網址', () => {
  assert.equal(WEZTERM_BUNDLE_REPO, 'Yooliang/asn')
  const sfx = /-(asn\.\d+)$/.exec(WEZTERM_BUNDLE_TAG)?.[1]
  assert.ok(sfx, `pins 的 tag 要是 wezterm-<版本>-asn.N：${WEZTERM_BUNDLE_TAG}`)
  assert.equal(WEZTERM_BUNDLE_TAG, `wezterm-${WEZTERM_VERSION}-${sfx}`)
  assert.equal(WEZTERM_SIGNER_WORKFLOW, 'Yooliang/asn/.github/workflows/wezterm-build.yml')
  assert.equal(WEZTERM_ZIP_URL, `https://github.com/Yooliang/asn/releases/download/${WEZTERM_BUNDLE_TAG}/WezTerm-windows-${WEZTERM_VERSION}-${sfx}.zip`)
  assert.ok(Number.isInteger(WEZTERM_ZIP_SIZE) && WEZTERM_ZIP_SIZE > 0)
  const src = read('scripts', 'fetch-wezterm.mjs')
  assert.ok(!src.includes('github.com/wezterm/wezterm'), 'Windows 取檔不能再出現上游官方下載網址（不退回上游）')
  assert.ok(!/ASN_SKIP_ATTEST|skipAttest/i.test(src), '不提供略過來源證明的開關')
  // pins 與 workflow 的關係：workflow 換新後綴要先進 main 才能發佈，新 release 的雜湊出來後 pins 才跟上，
  // 所以中間允許「pins 落後 workflow 剛好一號」；其餘（pins 超前、落後兩號以上、亂寫）都擋
  const wf = read('..', '..', '.github', 'workflows', 'wezterm-build.yml')
  assert.ok(pinsVsWorkflowOk(WEZTERM_BUNDLE_TAG, wf), `pins 的 ${WEZTERM_BUNDLE_TAG} 和 workflow 的 RELEASE_TAG 對不上`)
})

// workflow 的 ASN_SUFFIX 與 RELEASE_TAG 自己要一致；pins 的後綴等於它，或剛好小一號
function pinsVsWorkflowOk(pinsTag, wf) {
  const suffix = /^\s*ASN_SUFFIX: 'asn\.(\d+)'/m.exec(wf)?.[1]
  const rel = /^\s*RELEASE_TAG: '([^']+)'/m.exec(wf)?.[1]
  const up = /^\s*UPSTREAM_TAG: '([^']+)'/m.exec(wf)?.[1]
  if (!suffix || !rel || !up || rel !== `wezterm-${up}-asn.${suffix}`) return false
  const m = /^wezterm-(.+)-asn\.(\d+)$/.exec(pinsTag)
  if (!m || m[1] !== up) return false
  const p = Number(m[2]), w = Number(suffix)
  return p === w || p === w - 1
}

test('#1896 pins 與 workflow 後綴的關係：相等或落後一號才放行', () => {
  const wf = n => `  UPSTREAM_TAG: '20240203-110809-5046fc22'\n  ASN_SUFFIX: 'asn.${n}'\n  RELEASE_TAG: 'wezterm-20240203-110809-5046fc22-asn.${n}'\n`
  const t = n => `wezterm-20240203-110809-5046fc22-asn.${n}`
  assert.ok(pinsVsWorkflowOk(t(2), wf(2)), '相等')
  assert.ok(pinsVsWorkflowOk(t(1), wf(2)), '落後一號（新 release 還沒發）')
  assert.ok(!pinsVsWorkflowOk(t(3), wf(2)), 'pins 不能超前')
  assert.ok(!pinsVsWorkflowOk(t(1), wf(3)), '不能落後兩號')
  assert.ok(!pinsVsWorkflowOk(t(2), wf(2).replace("asn.2'\n", "asn.9'\n")), 'workflow 自己的 ASN_SUFFIX 與 RELEASE_TAG 要一致')
  assert.ok(!pinsVsWorkflowOk('wezterm-20230101-asn.2', wf(2)), '上游版本要一致')
})

test('#1896 發佈前檢查不寫死後綴：wezterm-release-prepare.sh 用 ${ASN_SUFFIX}', () => {
  const s = read('..', '..', '.github', 'scripts', 'wezterm-release-prepare.sh')
  assert.ok(!/-asn\.\d/.test(s), '不能寫死 -asn.N')
  assert.match(s, /wezterm-\$\{UPSTREAM_TAG\}-\$\{ASN_SUFFIX\}\.\$\{l\}\.tar\.xz/)
  assert.match(s, /"\$\{ASN_SUFFIX:\?\}"/, '要求 ASN_SUFFIX 必須有值')
})

test('先驗來源證明、綁本 repo＋wezterm-build.yml＋main；gh 不在或驗不過都丟錯', () => {
  const calls = []
  verifyAttestation('x.zip', (cmd, args) => { calls.push([cmd, args]); return { status: 0 } })
  assert.deepEqual(calls, [['gh', ['attestation', 'verify', 'x.zip', '--repo', 'Yooliang/asn', '--signer-workflow', WEZTERM_SIGNER_WORKFLOW, '--source-ref', 'refs/heads/main']]])
  assert.throws(() => verifyAttestation('x.zip', () => ({ status: 1, stderr: 'no attestations' })), /來源證明驗不過/)
  assert.throws(() => verifyAttestation('x.zip', () => ({ error: new Error('ENOENT') })), /需要 gh CLI/)
  const src = read('scripts', 'fetch-wezterm.mjs')
  const body = src.slice(src.indexOf('export async function fetchWezTerm'))
  assert.ok(body.indexOf('verifyAttestation(zipPath)') < body.indexOf('checkBytes(fs.readFileSync(zipPath)'), '先驗來源證明再驗雜湊')
  assert.ok(body.indexOf('checkBytes(fs.readFileSync(zipPath)') < body.indexOf("spawnSync(sysTar"), '兩項都過才解壓縮')
  assert.match(body, /catch \(e\) \{ fs\.rmSync\(zipPath, \{ force: true \}\); throw e \}/, '驗不過要刪快取並讓建置失敗')
})

test('ASN_SKIP_WEZTERM：取檔腳本略過時清空 resources/wezterm；發版看到這個變數（任何值）就失敗，打包前還要核對 SOURCE.txt', () => {
  const src = read('scripts', 'fetch-wezterm.mjs')
  const skip = src.slice(src.indexOf("if (process.env.ASN_SKIP_WEZTERM === '1')"), src.indexOf("if (process.platform !== 'win32')"))
  assert.ok(skip.indexOf('rmTree(outDir') >= 0 && skip.indexOf('rmTree(outDir') < skip.indexOf('return false'), '略過前先清空資料夾')
  assert.match(src, /const rmTree = dir => fs\.rmSync\(dir, \{ recursive: true, force: true \}\)/, 'rmTree 真的是整個資料夾砍掉')
  assert.equal(wezTermReleaseGuard({}), null)
  for (const v of ['1', '0', '']) assert.match(wezTermReleaseGuard({ ASN_SKIP_WEZTERM: v }), /不能略過 WezTerm/)
  const failed = []
  requireWezTermBundled({}, m => failed.push(m))
  assert.deepEqual(failed, [], '沒有 ASN_SKIP_WEZTERM 不呼叫 fail')
  for (const v of ['1', '0', '']) requireWezTermBundled({ ASN_SKIP_WEZTERM: v }, m => failed.push(m))
  assert.equal(failed.length, 3, '任何值都呼叫 fail')
  assert.ok(failed.every(m => m === wezTermReleaseGuard({ ASN_SKIP_WEZTERM: '1' }) || /不能略過 WezTerm/.test(m)))
  const rel = read('scripts', 'release.mjs')
  const iGuard = rel.indexOf('requireWezTermBundled(process.env, fail)')
  const iBump = rel.indexOf("run(node, ['scripts/bump.mjs'])")
  const iEnsure = rel.indexOf('ensureWezTerm({ run, node, fail })')
  const iBuild = rel.indexOf("'build', '--bundles', 'nsis'")
  assert.ok(iGuard >= 0 && iGuard < iBump, '改版本號之前就擋')
  assert.ok(iEnsure >= 0 && iEnsure < iBuild, '打包前先取檔並核對 SOURCE.txt（ensureWezTerm）')
  // 「取檔 → 核對 SOURCE.txt」搬進 ensureWezTerm 之後，順序改在那個函式裡守：先跑取檔腳本，再核對，核對不過就呼叫 fail
  const ensure = src.slice(src.indexOf('export function ensureWezTerm('), src.indexOf('export function wezTermReleaseGuard'))
  const iFetch = ensure.indexOf("run(node, ['scripts/fetch-wezterm.mjs'])")
  const iReady = ensure.indexOf('if (!wezTermReady())')
  assert.ok(iFetch >= 0 && iFetch < iReady && ensure.indexOf('fail(', iReady) > iReady, '取檔後、打包前核對 SOURCE.txt，不符就 fail')
  const ci = read('scripts', 'release-ci.mjs')
  assert.ok(ci.indexOf('ensureWezTerm({ run, node, fail })') >= 0 && ci.indexOf('ensureWezTerm({ run, node, fail })') < ci.indexOf("'scripts/build-hooks-exe.mjs'"), 'CI 候選包也在建置前先取檔核對')
})

test('雜湊與大小核對：任一項不符都丟錯', () => {
  const b = Buffer.from('abc')
  const h = crypto.createHash('sha256').update(b).digest('hex')
  checkBytes(b, h, 3, 't')
  assert.throws(() => checkBytes(b, h, 4, 't'), /大小不符/)
  assert.throws(() => checkBytes(b, '0'.repeat(64), 3, 't'), /雜湊不符/)
})

test('只附 7 個必要檔（含 mux-server；不附除錯檔、mesa 軟體算圖），加上授權與來源說明', () => {
  assert.deepEqual([...WEZTERM_FILES].sort(), ['OpenConsole.exe', 'conpty.dll', 'libEGL.dll', 'libGLESv2.dll', 'wezterm-gui.exe', 'wezterm-mux-server.exe', 'wezterm.exe'])
})

test('mux-server 與其他檔同一個壓縮檔、同一份雜湊核對：腳本取它、來源說明列它、缺檔會明確報錯、建置占位也有它', () => {
  const src = read('scripts', 'fetch-wezterm.mjs')
  assert.ok(WEZTERM_FILES.includes('wezterm-mux-server.exe'))
  assert.match(src, /壓縮檔裡找不到/)
  const sourceText = src.match(/const SOURCE_TEXT = `([^`]*)`/)[1]
  assert.match(sourceText, /wezterm-mux-server\.exe/)
  assert.ok(sourceText.includes('${WEZTERM_ZIP_SHA256}'))
  assert.match(sourceText, /7 個檔/)
  assert.match(read('src-tauri', 'build.rs'), /"wezterm-mux-server\.exe"/)
})

test('安裝掛鉤：WEZTERM_FILES 每個檔更新前都改名（清單一致）；.old 刪不掉就輪替到 .old1～.old9；裝完與解除安裝清 .old*', () => {
  const h = read('src-tauri', 'installer-hooks.nsh')
  const body = name => h.match(new RegExp(name + '\\n([\\s\\S]*?)!macroend'))[1]
  const pre = body('NSIS_HOOK_PREINSTALL')
  // 掛鉤手寫的清單必須與 WEZTERM_FILES 完全一致（新增檔漏列、多列都會紅），編號不重複
  const rows = [...pre.matchAll(/!insertmacro ASN_ROTATE (\d+) (\S+)/g)].map(m => [m[1], m[2]])
  assert.deepEqual(rows.map(r => r[1]).sort(), [...WEZTERM_FILES].sort())
  assert.equal(new Set(rows.map(r => r[0])).size, rows.length, '標籤編號不可重複')
  // 輪替：先刪、刪不掉就試下一個名字（.old、.old1～.old9），只動 wezterm 資料夾
  const rot = h.match(/!macro ASN_ROTATE ID FILE\n([\s\S]*?)!macroend/)[1]
  const sufs = [...rot.matchAll(/ASN_TRY_OLD \$\{ID\} \$\{FILE\} (\.old\d?)/g)].map(m => m[1])
  assert.deepEqual(sufs, ['.old', ...Array.from({ length: 9 }, (_, i) => `.old${i + 1}`)])
  const tryOld = h.match(/!macro ASN_TRY_OLD ID FILE SUF\n([\s\S]*?)!macroend/)[1]
  const iDel = tryOld.indexOf('Delete "$INSTDIR\\wezterm\\${FILE}${SUF}"')
  const iSkip = tryOld.indexOf('IfFileExists "$INSTDIR\\wezterm\\${FILE}${SUF}" +3 0')
  const iRen = tryOld.indexOf('Rename "$INSTDIR\\wezterm\\${FILE}" "$INSTDIR\\wezterm\\${FILE}${SUF}"')
  assert.ok(iDel >= 0 && iSkip > iDel && iRen > iSkip, '先刪、還在就跳過、否則改名')
  assert.match(tryOld, /Goto asn_done_\$\{ID\}/)
  assert.ok(rot.includes('IfFileExists "$INSTDIR\\wezterm\\${FILE}" 0 asn_done_${ID}'), '檔案不存在就略過')
  for (const m of ['NSIS_HOOK_PREINSTALL', 'NSIS_HOOK_POSTINSTALL', 'NSIS_HOOK_POSTUNINSTALL']) {
    assert.ok(body(m).includes('Delete "$INSTDIR\\wezterm\\*.old*"'), `${m} 要清 .old*`)
  }
  assert.ok(!/(taskkill|nsExec|KillProcess)/i.test(h), '掛鉤不殺任何程序')
  const code = h.replace(/^;.*$/gm, '')
  assert.ok(!/\$INSTDIR\\(?!wezterm\\|asn-cli|asn-askpass)[^"]*\.old/.test(code), '只動 wezterm 資料夾與既有的兩個檔')
  const wild = code.split('\n').filter(l => /Delete .*\*/.test(l))
  assert.ok(wild.length >= 3 && wild.every(l => l.includes('Delete "$INSTDIR\\wezterm\\*.old*"')), '萬用字元只能出現在 wezterm 子資料夾路徑下')
  assert.ok(rot.includes('.old9'), '輪替上限到 .old9')
})

test('Windows 專屬設定列的資源就是下載腳本取得的那些檔，放在安裝資料夾的 wezterm 底下；通用設定不列（Linux／安卓不該要這些檔）', () => {
  const win = JSON.parse(read('src-tauri', 'tauri.windows.conf.json')).bundle.resources
  const want = Object.fromEntries([...WEZTERM_FILES, 'LICENSE.md', 'SOURCE.txt'].map(f => [`resources/wezterm/${f}`, `wezterm/${f}`]))
  assert.deepEqual(win, want)
  const common = JSON.parse(read('src-tauri', 'tauri.conf.json')).bundle.resources
  assert.ok(!Object.keys(common).some(k => k.includes('wezterm')), '通用設定不能列 WezTerm（Linux、安卓沒有這些檔會建置失敗）')
})

test('下載的檔不進 git；發版與正式建置都會先取得；只在 Windows 取', () => {
  const ig = read('.gitignore')
  assert.match(ig, /^src-tauri\/resources\/$/m); assert.match(ig, /^\.cache\/$/m)
  assert.match(read('scripts', 'release.mjs'), /ensureWezTerm\(\{ run, node, fail \}\)/)
  assert.match(read('scripts', 'release-ci.mjs'), /ensureWezTerm\(\{ run, node, fail \}\)/)
  assert.match(read('scripts', 'fetch-wezterm.mjs'), /run\(node, \['scripts\/fetch-wezterm\.mjs'\]\)/)
  assert.match(JSON.parse(read('package.json')).scripts.build, /fetch-wezterm\.mjs/)
  assert.match(read('scripts', 'fetch-wezterm.mjs'), /process\.platform !== 'win32'/)
})

test('建置占位：沒取過時先放空檔讓 Tauri 建置過得去，但空檔不算就緒（發版會重新取得）', () => {
  assert.match(read('src-tauri', 'build.rs'), /ensure_wezterm_placeholders/)
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wez-ready-'))
  try {
    assert.equal(wezTermReady(d), false, '空資料夾')
    for (const f of [...WEZTERM_FILES, 'LICENSE.md', 'SOURCE.txt']) fs.writeFileSync(path.join(d, f), '')
    assert.equal(wezTermReady(d), false, '全是空檔＝占位，不算就緒')
    for (const f of [...WEZTERM_FILES, 'LICENSE.md', 'SOURCE.txt']) fs.writeFileSync(path.join(d, f), 'x')
    assert.equal(wezTermReady(d), false, 'SOURCE.txt 不是這次自建版的內容（例如舊建置留下的上游官方版）＝不算就緒，會重新取得')
    const src = read('scripts', 'fetch-wezterm.mjs')
    const sourceText = src.match(/const SOURCE_TEXT = `([^`]*)`/)[1]
      .replace(/\$\{WEZTERM_VERSION\}/g, WEZTERM_VERSION).replace(/\$\{WEZTERM_ZIP_URL\}/g, WEZTERM_ZIP_URL)
      .replace(/\$\{WEZTERM_ZIP_SHA256\}/g, WEZTERM_ZIP_SHA256).replace(/\$\{WEZTERM_BUNDLE_REPO\}/g, WEZTERM_BUNDLE_REPO)
      .replace(/\$\{WEZTERM_SIGNER_WORKFLOW\}/g, WEZTERM_SIGNER_WORKFLOW)
    fs.writeFileSync(path.join(d, 'SOURCE.txt'), sourceText)
    assert.equal(wezTermReady(d), true)
  } finally { fs.rmSync(d, { recursive: true, force: true }) }
})

test('Rust 預設找安裝資料夾裡的 wezterm；環境變數有設就只認它', () => {
  const rs = srcModule('launch/wezterm.rs')
  assert.match(rs, /join\("wezterm"\)/)
  assert.match(rs, /pub fn locate_with\(/)
})
