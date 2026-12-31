import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8').replace(/\r\n/g, '\n')
const hooks = () => read('src-tauri', 'installer-hooks.nsh')
const body = (h, name) => {
  const m = h.match(new RegExp(`!macro ${name}[^\\n]*\\n([\\s\\S]*?)!macroend`))
  assert.ok(m, `要有 ${name}`)
  return m[1]
}
const bs = String.fromCharCode(92)

test('#6154 勾刪除應用程式數據：終端服務資料夾 m 與兩個數據資料夾都刪，安裝資料夾最後移除', () => {
  const post = body(hooks(), 'NSIS_HOOK_POSTUNINSTALL')
  const gate = post.indexOf('${If} $DeleteAppDataCheckboxState = 1')
  const notUpdate = post.indexOf('${AndIf} $UpdateMode <> 1')
  assert.ok(gate >= 0 && notUpdate > gate, '只有勾了刪除應用程式數據、且不是更新模式才刪')
  const calls = [...post.matchAll(/!insertmacro ASN_RMDIR_RETRY (\d+) "([^"]+)"/g)].map(m => [m[1], m[2]])
  assert.deepEqual(calls.map(c => c[1]), [
    `$LOCALAPPDATA${bs}ASN${bs}m`,
    `$APPDATA${bs}\${BUNDLEID}`,
    `$LOCALAPPDATA${bs}\${BUNDLEID}`,
  ], 'm、Roaming 數據、Local 數據（含 EBWebView）三處都要刪')
  assert.equal(new Set(calls.map(c => c[0])).size, calls.length, '重試標籤編號不可重複')
  for (const [, dir] of calls) assert.ok(post.indexOf(dir) > notUpdate, `${dir} 必須在勾選條件裡面`)
  const iM = post.indexOf(`$LOCALAPPDATA${bs}ASN${bs}m`)
  const iWez = post.indexOf(`RMDir "$INSTDIR${bs}wezterm"`)
  const iAsn = post.indexOf(`RMDir "$LOCALAPPDATA${bs}ASN"`)
  const iInst = post.indexOf('RMDir "$INSTDIR"')
  assert.ok(iWez > iM && iAsn > iM && iInst > iM, '先刪 m，再移除空掉的 wezterm、ASN 與安裝資料夾')
  assert.ok(post.includes('SetShellVarContext current'), '數據資料夾照目前使用者解析，跟範本同一種')
})

test('#6154 數據資料夾刪不掉時有限次重試，最後排程重開機刪，不無限等', () => {
  const retry = body(hooks(), 'ASN_RMDIR_RETRY')
  assert.ok(retry.includes('RMDir /r "${DIR}"'), '先直接遞迴刪')
  assert.ok(retry.includes(`IfFileExists "\${DIR}${bs}*.*" 0 asn_rmdir_done_\${ID}`), '刪完確認還在不在')
  assert.match(retry, /IntOp \$R9 \$R9 \+ 1/)
  assert.match(retry, /\$\{If\} \$R9 < \d+/, '重試有上限')
  assert.ok(retry.includes('Sleep 500'), '等還沒退完的程序放掉檔案')
  assert.ok(retry.includes('RMDir /r /REBOOTOK "${DIR}"'), '還是刪不掉就排程重開機刪')
  assert.ok(retry.indexOf('Sleep 500') < retry.indexOf('RMDir /r /REBOOTOK'), '先重試、最後才排程')
})

test('#6154 沒勾或更新時不刪數據：遞迴刪除只出現在重試巨集、只在勾選條件裡被叫', () => {
  const h = hooks()
  const retry = body(h, 'ASN_RMDIR_RETRY')
  const rest = h.replace(retry, '')
  assert.ok(!/RMDir \/r/i.test(rest), '重試巨集以外不准有遞迴刪除')
  assert.ok(!rest.includes('RMDir /r "$INSTDIR"'), '安裝資料夾不整包遞迴刪（自訂位置可能有使用者的檔）')
  const post = body(h, 'NSIS_HOOK_POSTUNINSTALL')
  const beforeGate = post.slice(0, post.indexOf('${If} $DeleteAppDataCheckboxState = 1'))
  assert.ok(!beforeGate.includes('ASN_RMDIR_RETRY'), '勾選條件之前不叫重試刪除')
  assert.ok(!beforeGate.includes(`$LOCALAPPDATA${bs}ASN${bs}m`), '勾選條件之前不碰終端服務資料夾')
})

test('#6154 路徑跟程式對得上：m 的位置照 mux.rs、數據資料夾用範本的識別變數不寫死', () => {
  const mux = read('src-tauri', 'src', 'launch', 'mux.rs')
  assert.ok(mux.includes('local_app_data.join("ASN").join("m")'), 'mux.rs 的資料夾是 <LOCALAPPDATA>/ASN/m')
  const conf = JSON.parse(read('src-tauri', 'tauri.conf.json'))
  assert.equal(conf.productName, 'ASN', '預設安裝資料夾是 %LOCALAPPDATA%\\ASN，m 落在裡面')
  assert.equal(conf.bundle.windows.nsis.installMode, 'currentUser')
  const h = hooks()
  assert.ok(!/tw\.(irori|yooliang)/.test(h), '掛鉤不寫死識別名')
  assert.ok(h.includes(`$LOCALAPPDATA${bs}\${BUNDLEID}`), '數據資料夾走範本給的識別變數，識別改名自動跟上')
})

test('#6154 安裝資料夾裡的執行期記號解除安裝時清掉，更新模式不動安裝中記號', () => {
  const post = body(hooks(), 'NSIS_HOOK_POSTUNINSTALL')
  assert.ok(post.includes(`Delete "$INSTDIR${bs}asn-installed"`), '剛裝過記號照舊刪')
  const iGate = post.indexOf('${If} $UpdateMode <> 1')
  const iInstalling = post.indexOf(`Delete "$INSTDIR${bs}asn-installing"`)
  assert.ok(iGate >= 0 && iInstalling > iGate, '安裝中記號只有非更新模式才刪')
  assert.ok(post.includes(`Delete "$INSTDIR${bs}wezterm${bs}*.old*"`), '.old 照舊清')
})

test('#9041 勾了刪除資料：每個人搬過去的 desktop 也刪，機器資料夾裡別的東西和沒勾時都不動', () => {
  const h = hooks()
  const drop = body(h, 'ASN_DROP_OWN_DESKTOP')
  assert.ok(drop.includes(`FindFirst $R7 $R8 "\${HOME}${bs}machine-*"`), '每個 machine-* 都看')
  assert.deepEqual([...drop.matchAll(/ASN_RMDIR_RETRY \S+ "([^"]+)"/g)].map(m => m[1]), [`\${HOME}${bs}$R8${bs}desktop`, `\${HOME}${bs}$R8${bs}desktop.migrating`], '只刪 desktop 和搬到一半的，夥伴的 workers、cwd 和金鑰留著')
  assert.match(read('src-tauri', 'src', 'paths', 'own_data.rs'), /OWN_DIR: &str = "desktop"/, '名字跟程式同一個')
  const post = body(h, 'NSIS_HOOK_POSTUNINSTALL')
  const calls = [...post.matchAll(/!insertmacro ASN_DROP_OWN_DESKTOP (\d+) "([^"]+)"/g)]
  assert.deepEqual(calls.map(m => m[2]), ['$R6', `$PROFILE${bs}.asn`, `$PROFILE${bs}.irori-relay`])
  assert.equal(new Set(calls.map(m => m[1])).size, 3)
  assert.ok(post.includes('ReadEnvStr $R6 ASN_HOME') && post.includes('ReadEnvStr $R6 IRORI_HOME') && post.includes('${If} $R6 != ""'), '沒設 ASN_HOME 就不碰空路徑')
  assert.ok(calls.every(m => m.index > post.indexOf('${AndIf} $UpdateMode <> 1')), '都在勾選條件裡面')
})
