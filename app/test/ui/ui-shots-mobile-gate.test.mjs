// #3251：asn-ui-shots.yml 的「手機畫面比對」擋關結構守門：拿掉嚴格、容許值 0、continue-on-error 守門、彙總 job 任何一條都要紅。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const WF = fs.readFileSync(new URL('../../../.github/workflows/asn-ui-shots.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

// 取出某個 job 的文字（兩格縮排的 key 到下一個 job）
const jobText = (src, key) => {
  const m = src.match(new RegExp(`^  ${key}:\\n([\\s\\S]*?)(?=^  [\\w-]+:\\n|(?![\\s\\S]))`, 'm'))
  return m ? m[0] : ''
}
const activeLines = t => t.split('\n').filter(l => !/^\s*#/.test(l)).join('\n')

export const mobileGateProblems = src => {
  const p = []
  const mobile = activeLines(jobText(src, 'ui-shots-mobile')), gate = activeLines(jobText(src, 'ui-shots-mobile-gate'))
  if (!mobile) return ['找不到 ui-shots-mobile job']
  if (/continue-on-error/.test(mobile)) p.push('手機組不准 continue-on-error')
  const cmd = mobile.split('\n').find(l => /ui-shots\.mjs/.test(l)) ?? ''
  for (const [re, why] of [[/--strict/, '--strict'], [/--pixel-tolerance 0(?!\.)(\s|$)/, '--pixel-tolerance 0'], [/--page m(\s|$)/, '--page m'], [/--shard \$\{\{ matrix\.shard \}\}\/6/, '--shard 分片'], [/^(?!.*--limit)/, '不准 --limit（要全跑）']]) {
    if (!re.test(cmd)) p.push(`手機組的指令缺少 ${why}`)
  }
  if (!/shard: \[1, 2, 3, 4, 5, 6\]/.test(mobile)) p.push('matrix 要有 6 片')
  if (!/name: 手機畫面比對 \$\{\{ matrix\.shard \}\}\/6/.test(mobile)) p.push('分片檢查名稱要固定')
  if (!gate) p.push('找不到彙總 job')
  else {
    if (!/name: 手機畫面比對（彙總）/.test(gate)) p.push('彙總檢查名稱要固定')
    if (!/needs: ui-shots-mobile\b/.test(gate)) p.push('彙總要 needs 手機組')
    if (!/if: always\(\)/.test(gate)) p.push('彙總要 if: always()（分片失敗時也要紅，不能被略過）')
    if (!/\[ "\$RESULT" = "success" \]/.test(gate)) p.push('彙總必須要求結果＝success')
    if (/continue-on-error|\|\| true/.test(gate)) p.push('彙總不准吞掉失敗')
  }
  const paths = (src.match(/^ {4}paths:\n((?: {6}- .*\n)+)/m)?.[1] ?? '')
  for (const g of ['app/ui/**', 'shared/**', 'release/prep.mjs', 'app/test/smoke/shots/**', '.github/workflows/asn-ui-shots.yml']) if (!paths.includes(`'${g}'`)) p.push(`觸發路徑缺 ${g}`)
  if (/relay\/asn/.test(paths)) p.push('不存在的 relay/asn 路徑要移除')
  return p
}

test('#3251 手機畫面比對：目前的 workflow 通過守門', () => assert.deepEqual(mobileGateProblems(WF), []))

test('#3251 守門自我測試：拿掉或改鬆任一條件都要紅（改的是記憶體裡的文字，不碰檔案）', () => {
  const broken = (from, to) => { assert.ok(WF.includes(from), `找不到要改的段落：${from}`); return mobileGateProblems(WF.replace(from, to)).length }
  const M = '--page m --shard ${{ matrix.shard }}/6 --strict --pixel-tolerance 0'
  assert.ok(broken(' --strict --pixel-tolerance 0', ' --pixel-tolerance 0') > 0, '拿掉 --strict')
  assert.ok(broken('--pixel-tolerance 0\n', '--pixel-tolerance 0.001\n') > 0, '容許值放寬')
  assert.ok(broken(M, M + ' --limit 60') > 0, '加 --limit')
  assert.ok(broken('--page m --shard', '--shard') > 0, '拿掉 --page m')
  assert.ok(broken('    name: 手機畫面比對 ${{ matrix.shard }}/6\n', '    name: 手機畫面比對 ${{ matrix.shard }}/6\n    continue-on-error: true\n') > 0, '手機組 continue-on-error')
  assert.ok(broken('\n    if: always()\n', '\n') > 0, '彙總拿掉 always()')
  assert.ok(broken('[ "$RESULT" = "success" ]', 'true') > 0, '彙總不檢查結果')
  assert.ok(broken("      - 'shared/**'\n", '') > 0, '觸發路徑拿掉 shared')
  assert.ok(broken("      - 'release/prep.mjs'\n", "      - 'relay/asn/scripts/smoke*'\n") > 0, '換回不存在的路徑')
  assert.ok(broken('shard: [1, 2, 3, 4, 5, 6]', 'shard: [1, 2, 3]') > 0, '分片少了')
})
