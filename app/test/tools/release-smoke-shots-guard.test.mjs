// #2744 發版流程（asn-release.yml）desktop 工作：冒煙失敗時留下畫面的守門。
// 演練流程早就有同一組（release-rehearsal-guard.test.mjs 的 SHOTS_GLOB 與上傳規則）；發版流程是這張補上的，這裡釘住：
//   1. 建置步驟（冒煙在 release-ci.mjs 裡跑）有 ASN_SMOKE_SHOTS，值是 ${{ runner.temp }}/asn-smoke-shots；
//   2. 有且只有一個上傳冒煙截圖的步驟：if: failure()、用釘住版本的 upload-artifact（與同一個工作裡其他上傳同一版）、
//      path 只有「ASN_SMOKE_SHOTS 那個目錄」底下的 *.png（不是整個資料夾、不是別的目錄）、if-no-files-found: ignore、
//      保留不超過 7 天、overwrite: true、名稱帶 run_attempt；
//   3. 順序：建置 → e2e 截圖上傳 → 冒煙截圖上傳 → 安裝檔上傳。
// 開頭的 stripComments／jobsOf／stepsOf／uploadPaths 是 release-rehearsal-guard.test.mjs 同名函式的副本（解析方式一致）：
// 那支沒有匯出它們，而 import 一支測試檔會把它的測試再跑一遍；release-workflow-guard.test.mjs 已經超過檔案長度上限，不能再加行，所以另開新檔。
// 風格比照那兩支（字串與正則，不引入 yaml 套件）：先剝註解再比對；每條規則附「壞例子」，證明規則會紅。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const root = new URL('../../../', import.meta.url)
const RELEASE = '.github/workflows/asn-release.yml'
// 讀進來先把 CRLF 換成 LF：本機工作樹（autocrlf=true）是 CRLF，壞例子的多行 LF 字串才找得到
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')

/** 剝掉 # 註解：整行註解與「空白＋#」之後的尾註解（YAML 的 # 前面一定有空白） */
const stripComments = src => src.split('\n').map(l => l.replace(/(^|\s)#.*$/, '')).join('\n')

/** 取 jobs 底下每個 job 的文字：{ 名稱: 整段 } */
const jobsOf = src => {
  const lines = src.split('\n')
  const i = lines.findIndex(l => l.startsWith('jobs:'))
  if (i < 0) return {}
  const out = {}
  let name = null
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j]
    if (l.trim() !== '' && !/^\s/.test(l)) break
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l)
    if (m) { name = m[1]; out[name] = []; continue }
    if (name) out[name].push(l)
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('\n')]))
}

/** 取一個 job 文字裡的每個步驟（6 格縮排的 "- " 開頭到下一個步驟前） */
const stepsOf = jobText => jobText.split(/^(?= {6}- )/m).filter(s => /^ {6}- /.test(s))

/** 取步驟裡 with.path 的每一行（單行或 | 區塊）；沒有回 [] */
const uploadPaths = step => {
  const lines = step.split('\n')
  const i = lines.findIndex(l => /^\s+path:/.test(l))
  if (i < 0) return []
  const v = lines[i].replace(/^\s+path:\s*/, '').trim()
  if (!/^[|>][+-]?$/.test(v)) return [v]
  const indent = /^\s*/.exec(lines[i])[0].length
  const out = []
  for (let j = i + 1; j < lines.length; j++) {
    if (lines[j].trim() === '') continue
    if (/^\s*/.exec(lines[j])[0].length <= indent) break
    out.push(lines[j].trim())
  }
  return out
}

const SHOTS_DIR = '${{ runner.temp }}/asn-smoke-shots'
const SHOTS_NAME = 'asn-smoke-shots-desktop-${{ github.run_attempt }}'
const BUILD_CMD = 'node ../release/release-ci.mjs'
const MAX_DAYS = 7
/** 上傳步驟 with: 底下的欄位（10 格縮排） */
const withField = (step, key) => new RegExp(`^ {10}${key}:[ \\t]*(\\S.*?)[ \\t]*$`, 'm').exec(step)?.[1] ?? null
const usesOf = step => /^(?: {6}- | {8})uses:[ \t]*(\S+)/m.exec(step)?.[1] ?? null
const isShotsStep = step => uploadPaths(step).some(p => p.includes('asn-smoke-shots')) || /smoke-shots/.test(withField(step, 'name') ?? '')

/** 檢查發版 workflow 的 desktop 工作；回違規訊息陣列，空陣列＝通過 */
export const checkSmokeShots = raw => {
  const desktop = jobsOf(stripComments(raw)).desktop
  if (!desktop) return ['找不到 desktop 工作']
  const steps = stepsOf(desktop)
  const bad = []
  // 1. 建置步驟帶 ASN_SMOKE_SHOTS
  const builds = steps.filter(s => s.includes(BUILD_CMD))
  if (builds.length !== 1) return [`desktop 要剛好有一個跑 ${BUILD_CMD} 的建置步驟，現在有 ${builds.length} 個`]
  const envDir = /^\s+ASN_SMOKE_SHOTS:[ \t]*(\S.*?)[ \t]*$/m.exec(builds[0])?.[1] ?? null
  if (envDir !== SHOTS_DIR) bad.push(`建置步驟的 ASN_SMOKE_SHOTS 要是 ${SHOTS_DIR}，現在是 ${envDir ?? '沒有設'}`)
  // 2. 冒煙截圖上傳：有且只有一個
  const ups = steps.filter(s => s.includes('actions/upload-artifact@'))
  const shots = ups.filter(isShotsStep)
  if (shots.length !== 1) return [...bad, `desktop 要剛好有一個冒煙截圖上傳步驟，現在有 ${shots.length} 個`]
  const step = shots[0]
  const paths = uploadPaths(step)
  if (paths.length !== 1 || paths[0] !== `${envDir ?? SHOTS_DIR}/*.png`) bad.push(`冒煙截圖上傳的 path 只能是 ASN_SMOKE_SHOTS 那個目錄底下的 *.png（${envDir ?? SHOTS_DIR}/*.png），現在是 [${paths.join(', ')}]`)
  if (!/^ {8}if:[ \t]*failure\(\)[ \t]*$/m.test(step)) bad.push('冒煙截圖上傳只能在 if: failure() 時')
  const ref = usesOf(step)
  if (!/^actions\/upload-artifact@[0-9a-f]{40}$/.test(ref ?? '')) bad.push(`冒煙截圖上傳的 upload-artifact 要釘到 40 位 commit，現在是 ${ref}`)
  const others = new Set(ups.filter(s => s !== step).map(usesOf))
  if (others.size !== 1 || !others.has(ref)) bad.push(`冒煙截圖上傳的 upload-artifact 版本要和同一個工作裡其他上傳一致：[${[...others].join(', ')}] 對 ${ref}`)
  if (withField(step, 'name') !== SHOTS_NAME) bad.push(`冒煙截圖的產物名稱要是 ${SHOTS_NAME}（帶 run_attempt，重跑不撞名），現在是 ${withField(step, 'name')}`)
  if (withField(step, 'if-no-files-found') !== 'ignore') bad.push(`冒煙截圖上傳要 if-no-files-found: ignore，現在是 ${withField(step, 'if-no-files-found')}`)
  if (withField(step, 'overwrite') !== 'true') bad.push(`冒煙截圖上傳要 overwrite: true，現在是 ${withField(step, 'overwrite')}`)
  const days = Number(withField(step, 'retention-days'))
  if (!(days >= 1 && days <= MAX_DAYS)) bad.push(`冒煙截圖上傳要保留 1～${MAX_DAYS} 天，現在是 ${withField(step, 'retention-days')}`)
  // 3. 順序：建置 → e2e 截圖 → 冒煙截圖 → 安裝檔
  const at = name => steps.findIndex(s => s.includes('actions/upload-artifact@') && (withField(s, 'name') ?? '').startsWith(name))
  const order = [steps.indexOf(builds[0]), at('asn-e2e-shots'), steps.indexOf(step), at('asn-installer-unsigned')]
  if (order.some(i => i < 0) || order.some((v, i) => i > 0 && v <= order[i - 1])) bad.push(`步驟順序要是 建置 → e2e 截圖上傳 → 冒煙截圖上傳 → 安裝檔上傳，現在的位置是 [${order.join(', ')}]`)
  return bad
}

const release = read(RELEASE)
const mutate = (from, to) => {
  assert.ok(release.includes(from), `壞例子的替換目標不存在：${from}`)
  return release.replace(from, () => to)
}
const flagged = (src, re) => checkSmokeShots(src).some(m => re.test(m))

const ENV_LINE = '          ASN_SMOKE_SHOTS: ${{ runner.temp }}/asn-smoke-shots\n'
const PATH_LINE = 'path: ${{ runner.temp }}/asn-smoke-shots/*.png'
const SHOTS_STEP = '      - name: 冒煙失敗時上傳截圖\n'
const INSTALLER_STEP = '      - name: 上傳安裝檔與 SHA256SUMS.txt\n'
const E2E_STEP = '      - name: 跑全套測試（在建好的產物之後）\n'

test('#2744 發版 desktop：冒煙失敗時留畫面的設定通過全部守門', () => {
  assert.deepEqual(checkSmokeShots(release), [])
})

test('#2744 至少命中數：desktop 讀得到 8 個以上步驟、1 個建置、4 個上傳（e2e 截圖、冒煙截圖、安裝檔、除錯檔），規則不會因解析不到而靜默失效', () => {
  const steps = stepsOf(jobsOf(stripComments(release)).desktop ?? '')
  assert.ok(steps.length >= 8, `desktop 只讀到 ${steps.length} 個步驟，解析可能失效`)
  const ups = steps.filter(s => s.includes('actions/upload-artifact@'))
  assert.equal(ups.length, 4, 'desktop 的上傳步驟數不對（e2e 截圖、冒煙截圖、安裝檔、除錯檔）')
  assert.equal(ups.filter(isShotsStep).length, 1)
  assert.equal(steps.filter(s => s.includes(BUILD_CMD)).length, 1)
})

test('#2744 壞例子：建置步驟沒有 ASN_SMOKE_SHOTS、改成別的目錄、只寫在註解裡都會紅', () => {
  assert.ok(flagged(mutate(ENV_LINE, ''), /ASN_SMOKE_SHOTS 要是/))
  assert.ok(flagged(mutate(ENV_LINE, '          ASN_SMOKE_SHOTS: ${{ runner.temp }}/shots\n'), /ASN_SMOKE_SHOTS 要是/))
  assert.ok(flagged(mutate(ENV_LINE, '          ASN_SMOKE_SHOTS: ${{ runner.temp }}\n'), /ASN_SMOKE_SHOTS 要是/))
  assert.ok(flagged(mutate(ENV_LINE, '          # ASN_SMOKE_SHOTS: ${{ runner.temp }}/asn-smoke-shots\n'), /ASN_SMOKE_SHOTS 要是/), '註解裡寫的不算')
})

test('#2744 壞例子：上傳的 path 放寬成整個資料夾、整個 runner.temp、別的目錄、多帶一行都會紅', () => {
  for (const p of ['${{ runner.temp }}/asn-smoke-shots', '${{ runner.temp }}/asn-smoke-shots/*', '${{ runner.temp }}/*', '${{ runner.temp }}/**/*.png', '${{ runner.temp }}/asn-e2e-keep/*.png', 'app/src-tauri/target/**', '${{ runner.temp }}/asn-smoke-shots-x/*.png']) {
    assert.ok(flagged(mutate(PATH_LINE, `path: ${p}`), /path 只能是/), p)
  }
  assert.ok(flagged(mutate(PATH_LINE, 'path: |\n            ${{ runner.temp }}/asn-smoke-shots/*.png\n            ${{ runner.temp }}/asn-e2e-keep/*'), /path 只能是/), '多帶一行')
  assert.ok(!flagged(mutate(PATH_LINE, 'path: |\n            ${{ runner.temp }}/asn-smoke-shots/*.png'), /path 只能是/), '區塊寫法只有同一行時照樣通過')
})

test('#2744 壞例子：ASN_SMOKE_SHOTS 與上傳 path 不是同一個目錄會紅（兩邊各改一邊）', () => {
  // 只改環境變數：截圖寫到 shots，上傳還在找 asn-smoke-shots
  const envOnly = mutate(ENV_LINE, '          ASN_SMOKE_SHOTS: ${{ runner.temp }}/shots\n')
  assert.ok(flagged(envOnly, /ASN_SMOKE_SHOTS 要是/) && flagged(envOnly, /path 只能是/))
  // 兩邊一起改成別的目錄：同一個目錄沒錯，但不是規定的那個
  const both = mutate(PATH_LINE, 'path: ${{ runner.temp }}/shots/*.png').replace(ENV_LINE, () => '          ASN_SMOKE_SHOTS: ${{ runner.temp }}/shots\n')
  assert.ok(flagged(both, /ASN_SMOKE_SHOTS 要是/))
  assert.deepEqual(checkSmokeShots(both).filter(m => /path 只能是/.test(m)), [], '兩邊一致時 path 這條不報，由第一條擋住目錄不對')
})

test('#2744 壞例子：if: failure() 拿掉、改成 always()、加別的條件都會紅', () => {
  const cond = '        if: failure()\n        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4.6.2\n        with:\n          name: asn-smoke-shots-desktop-'
  assert.ok(flagged(mutate(cond, cond.replace('        if: failure()\n', '')), /if: failure\(\)/))
  assert.ok(flagged(mutate(cond, cond.replace('failure()', 'always()')), /if: failure\(\)/))
  assert.ok(flagged(mutate(cond, cond.replace('failure()', "failure() || steps.shotwarn.outputs.warn == 'true'")), /if: failure\(\)/))
  assert.ok(flagged(mutate(cond, cond.replace('failure()', 'success()')), /if: failure\(\)/))
})

test('#2744 壞例子：upload-artifact 沒釘版本、短 SHA、和別的上傳不同版都會紅', () => {
  const sha = 'ea165f8d65b6e75b540449e92b4886f43607fa02'
  const one = `      - name: 冒煙失敗時上傳截圖\n        if: failure()\n        uses: actions/upload-artifact@${sha} # v4.6.2\n`
  assert.ok(flagged(mutate(one, one.replace(`@${sha}`, '@v4')), /釘到 40 位/))
  assert.ok(flagged(mutate(one, one.replace(`@${sha}`, '@ea165f8')), /釘到 40 位/))
  assert.ok(flagged(mutate(one, one.replace(sha, '0'.repeat(40))), /版本要和同一個工作裡其他上傳一致/), '釘住了但和別的上傳不同版')
})

test('#2744 壞例子：名稱沒帶 run_attempt、if-no-files-found 不是 ignore、保留超過 7 天、沒有 overwrite 都會紅', () => {
  const tail = 'path: ${{ runner.temp }}/asn-smoke-shots/*.png\n          if-no-files-found: ignore\n          retention-days: 7\n          overwrite: true\n'
  assert.ok(flagged(mutate('name: asn-smoke-shots-desktop-${{ github.run_attempt }}', 'name: asn-smoke-shots-desktop'), /產物名稱/))
  for (const v of ['error', 'warn']) assert.ok(flagged(mutate(tail, tail.replace('ignore', v)), /if-no-files-found: ignore/), v)
  assert.ok(flagged(mutate(tail, tail.replace('          if-no-files-found: ignore\n', '')), /if-no-files-found: ignore/))
  for (const v of ['8', '30', '90']) assert.ok(flagged(mutate(tail, tail.replace('retention-days: 7', `retention-days: ${v}`)), /保留 1～7 天/), v)
  assert.ok(flagged(mutate(tail, tail.replace('          retention-days: 7\n', '')), /保留 1～7 天/))
  assert.ok(flagged(mutate(tail, tail.replace('          overwrite: true\n', '')), /overwrite: true/))
})

test('#2744 壞例子：冒煙截圖上傳整個拿掉、多出第二個、排錯位置都會紅', () => {
  const start = release.indexOf(SHOTS_STEP)
  const end = release.indexOf(INSTALLER_STEP)
  assert.ok(start > 0 && end > start, '找不到冒煙截圖上傳步驟')
  const block = release.slice(start, end)
  const without = release.slice(0, start) + release.slice(end)
  assert.ok(flagged(without, /剛好有一個冒煙截圖上傳步驟，現在有 0 個/))
  assert.ok(flagged(without.replace(INSTALLER_STEP, () => block + block.replace('冒煙失敗時上傳截圖', '冒煙失敗時再上傳一次') + INSTALLER_STEP), /現在有 2 個/))
  // 排在 e2e 截圖上傳之前（e2e 步驟前面）
  assert.ok(flagged(without.replace(E2E_STEP, () => block + E2E_STEP), /步驟順序/))
  // 排在安裝檔上傳之後（除錯檔上傳前面）
  assert.ok(flagged(without.replace('      - name: 上傳除錯檔\n', () => block + '      - name: 上傳除錯檔\n'), /步驟順序/))
  // 排在建置之前
  assert.ok(flagged(without.replace('      - name: 建置未簽章安裝檔\n', () => block + '      - name: 建置未簽章安裝檔\n'), /步驟順序/))
})

test('#2744 壞例子：建置步驟不見或有兩個時報清楚的訊息，不是靜默通過', () => {
  assert.ok(flagged(mutate(BUILD_CMD, 'node ../release/other.mjs'), /要剛好有一個跑/))
  assert.ok(flagged('on:\n  push:\n', /找不到 desktop 工作/))
})
