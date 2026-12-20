import { sorted, permsOf, needsOf, stepsOf, textOf } from './workflow-model.mjs'
import { BRIDGE_ARCHS, bridgeName, cliName } from '../../../release/linux_latest_lib.mjs'

const SIGN_JOB = 'linux-sign'
const AUTO_IF = "needs.guard.outputs.auto == 'true'"

const BRIDGE_JOB = 'linux-bridge'
export const checkBridge = wf => {
  const bad = [], jobs = wf.jobs
  const bj = jobs[BRIDGE_JOB] ?? {}, aj = jobs['attest-linux'] ?? {}
  const runs = id => stepsOf(jobs[id] ?? {}).map(s => s.run ?? '').join('\n')
  const has = (text, line) => text.split('\n').some(l => l.trim() === line)
  const uploadOf = (job, name) => stepsOf(job).find(s => /^actions\/upload-artifact@/.test(s.uses ?? '') && s.with?.name === name)?.with
  const build = runs(BRIDGE_JOB), merge = runs('attest-linux')
  const attested = String(stepsOf(aj).find(s => /^actions\/attest-build-provenance@/.test(s.uses ?? ''))?.with?.['subject-path'] ?? '')
  const signed = String(uploadOf(jobs[SIGN_JOB] ?? {}, 'asn-linux-signed')?.path ?? '')
  const sign = runs(SIGN_JOB)
  if (bj.if !== AUTO_IF || needsOf(bj).join() !== 'guard') bad.push('linux-bridge 要依賴 guard 並看自動發版開關')
  if (bj.environment !== undefined || bj.env !== undefined || /secrets\./.test(textOf(bj))) bad.push('linux-bridge 不准 environment、secrets、job 層 env')
  if (sorted(permsOf(bj) ?? {}) !== 'contents: read') bad.push('linux-bridge 的權限只有 contents: read')
  if (!has(String(stepsOf(bj).map(s => s.env?.VERSION ?? '').join('\n')), '${{ needs.guard.outputs.version }}') || !build.includes('if [ "$got" != "asn-bridge $VERSION" ]; then')) bad.push('linux-bridge 要實跑 x86_64 的 --version 對 guard 的版本')
  const bu = uploadOf(bj, 'asn-bridge-unsigned')
  if (!bu || bu['if-no-files-found'] !== 'error' || String(bu['retention-days']) !== '14') bad.push('linux-bridge 要上傳 asn-bridge-unsigned（找不到檔就紅、保留 14 天）')
  if (stepsOf(bj).filter(s => /^actions\/upload-artifact@/.test(s.uses ?? '')).length !== 1) bad.push('linux-bridge 只准上傳一包')
  if (!/"\$venv\/bin\/pip" install --require-hashes --no-deps --only-binary=:all: -r "\$GITHUB_WORKSPACE\/ci\/ziglang-requirements\.txt"/.test(build)) bad.push('zig 要用雜湊鎖定安裝（--require-hashes）')
  if (!/^cargo install cargo-zigbuild --locked --version \d+\.\d+\.\d+$/m.test(build)) bad.push('cargo-zigbuild 要釘版本並 --locked')
  for (const [id, j] of Object.entries(jobs)) if (id !== BRIDGE_JOB && /zigbuild|ziglang|zig-venv|build:linux-bridge|-unknown-linux-musl|cargo\s+install/.test(textOf(j))) bad.push(`${id} 不准裝橋的建置工具或建橋`)
  const dl = name => stepsOf(aj).find(s => /^actions\/download-artifact@/.test(s.uses ?? '') && s.with?.name === name)?.with?.path
  if (dl('asn-linux-installers') !== 'linux-in' || dl('asn-bridge-unsigned') !== 'bridge-in') bad.push('attest-linux 要把兩包下載到不同資料夾（橋那一包在 bridge-in）')
  if (/bridge-in\/\*|bridge-in\/\.(?:\s|$)|cp\s+-r/m.test(merge) || (merge.match(/^\s*cp\s.*$/gm) ?? []).map(l => l.trim()).join('|') !== 'cp "../bridge-in/$bridge" "$bridge"') bad.push('合併只准照預期檔名一個一個取（不准整包複製）')
  const steps = ['line=$(awk -v n="$bridge" \'$2 == n\' ../bridge-in/SHA256SUMS.txt)', '(cd ../bridge-in && printf \'%s\\n\' "$line" | sha256sum -c --strict -)', 'if [ -e "$bridge" ]; then echo "安裝檔那一包已經有 $bridge：不覆蓋" >&2; exit 1; fi', 'cp "../bridge-in/$bridge" "$bridge"']
  const at = steps.map(l => merge.split('\n').findIndex(x => x.trim() === l))
  if (at.some((p, i) => p < 0 || (i > 0 && p < at[i - 1]))) bad.push('合併要依序：取雜湊行、核對、確認不覆蓋、複製')
  const au = uploadOf(aj, 'asn-linux-unsigned')
  if (!au || au.path !== 'linux-in/*' || au['if-no-files-found'] !== 'error' || String(au['retention-days']) !== '14') bad.push('attest-linux 要上傳合併後的 asn-linux-unsigned')
  const order = stepsOf(aj).map(s => s.uses?.split('@')[0] ?? 'run').join(',')
  if (order !== 'actions/download-artifact,actions/download-artifact,run,actions/attest-build-provenance,actions/upload-artifact') bad.push('attest-linux 的順序要是：下載兩包、合併、來源證明、上傳')
  for (const [id, j] of Object.entries(jobs)) if (id !== 'attest-linux' && uploadOf(j, 'asn-linux-unsigned')) bad.push(`只有 attest-linux 可以上傳 asn-linux-unsigned（${id} 有）`)
  for (const arch of BRIDGE_ARCHS) {
    const ARCH = arch.toUpperCase()
    const out = arch === 'x86_64' ? 'asn-bridge' : `asn-bridge-${arch}`
    const asset = bridgeName('*', arch)
    if (!has(build, `npm run build:linux-bridge -- --target ${arch}-unknown-linux-musl`)) bad.push(`${arch}：linux-bridge 沒有建 asn-bridge`)
    if (!has(build, `cp src-tauri/target/linux/${out} "$out/${bridgeName('${VERSION}', arch)}"`)) bad.push(`${arch}：asn-bridge 沒有收進成品資料夾`)
    if (!has(merge, `for bridge in ${[bridgeName, cliName].flatMap(n => BRIDGE_ARCHS.map(a => n('${version}', a))).join(' ')}; do`)) bad.push(`${arch}：asn-bridge 沒有併進未簽章包`)
    if (!has(attested, `linux-in/${asset}`)) bad.push(`${arch}：asn-bridge 沒有來源證明`)
    if (!has(sign, `for bridge in ${BRIDGE_ARCHS.map(a => `"$BRIDGE_${a.toUpperCase()}"`).join(' ')}; do`)) bad.push(`${arch}：asn-bridge 沒有簽章`)
    if (!has(sign, `node release/ci_verify_sig.mjs --conf app/src-tauri/tauri.conf.json --exe "linux-in/$BRIDGE_${ARCH}" --before-sha "$BEFORE_SHA_${ARCH}"`)) bad.push(`${arch}：asn-bridge 簽完沒有驗簽`)
    for (const p of [`linux-in/${asset}`, `linux-in/${asset}.sig`]) if (!has(signed, p)) bad.push(`${arch}：asn-linux-signed 少了 ${p}`)
  }
  if (!has(sign, `for arch in ${BRIDGE_ARCHS.join(' ')}; do`) || !sign.includes('if [ ! -s "$bridge" ]; then echo "缺 $bridge" >&2; exit 1; fi')) bad.push('linux-sign 要先確認兩個 asn-bridge 都在')
  if (!has(sign, 'node ../app/node_modules/@tauri-apps/cli/tauri.js signer sign "$bridge" > /dev/null') || !has(sign, 'test -s "$bridge.sig"')) bad.push('asn-bridge 沒有簽章：簽章迴圈要用同一支 tauri signer 並確認 .sig 不是空的')
  return bad
}
