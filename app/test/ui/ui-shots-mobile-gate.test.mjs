// #3251：asn-ui-shots.yml 的「手機畫面比對」擋關結構守門：拿掉嚴格、容許值 0、continue-on-error 守門、彙總 job 任何一條都要紅。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const EVT = ['github', 'event_name'].join('.')
const WF = fs.readFileSync(new URL('../../../.github/workflows/asn-ui-shots.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

// 取出某個 job 的文字（兩格縮排的 key 到下一個 job）
const jobText = (src, key) => {
  const m = src.match(new RegExp(`^  ${key}:\\n([\\s\\S]*?)(?=^  [\\w-]+:\\n|(?![\\s\\S]))`, 'm'))
  return m ? m[0] : ''
}
export const RUNS_ON = "${{ (github.event.pull_request.head.repo.fork && fromJSON('\"ubuntu-24.04\"')) || fromJSON(vars.UI_SHOTS_RUNS_ON || '\"ubuntu-24.04\"') }}"
const activeLines = t => t.split('\n').filter(l => !/^\s*#/.test(l)).join('\n')

export const mobileGateProblems = src => {
  const p = []
  const mobile = activeLines(jobText(src, 'ui-shots-mobile')), gate = activeLines(jobText(src, 'ui-shots-mobile-gate'))
  if (!mobile) return ['找不到 ui-shots-mobile job']
  if (/continue-on-error/.test(mobile)) p.push('手機組不准 continue-on-error')
  if (!mobile.includes(`    runs-on: ${RUNS_ON}\n`)) p.push('手機組的 runs-on 一定要讀 repo 變數 UI_SHOTS_RUNS_ON、沒設就用 GitHub 機器（不准寫死 self-hosted，機器出事要能刪變數退回）')
  if (/self-hosted/.test(mobile)) p.push('手機組不准寫死 self-hosted')
  if (!/find "\$GITHUB_WORKSPACE" -mindepth 1 -delete/.test(mobile) || !/rm -rf "\$RUNNER_TEMP\/ui-shots"/.test(mobile)) p.push('手機組第一步要清掉自架機器上留下的工作目錄與暫存')
  const cmd = mobile.split('\n').find(l => /ui-shots\.mjs/.test(l)) ?? ''
  for (const [re, why] of [[/--strict/, '--strict'], [/--mobile-tolerance(\s|$)/, '--mobile-tolerance（容差常數）'], [/^(?!.*--(pixel|color)-tolerance)/, '手機組不准在 workflow 寫死容許值數字'], [/--page list --max-width 500(\s|$)/, '--page list --max-width 500（清單頁窄版）'], [/--shard \$\{\{ matrix\.shard \}\}\/6/, '--shard 分片'], [/^(?!.*--limit)/, '不准 --limit（要全跑）']]) {
    if (!re.test(cmd)) p.push(`手機組的指令缺少 ${why}`)
  }
  if (!/shard: \[1, 2, 3, 4, 5, 6\]/.test(mobile)) p.push('matrix 要有 6 片')
  if (!/name: 手機畫面比對 \$\{\{ matrix\.shard \}\}\/6/.test(mobile)) p.push('分片檢查名稱要固定')
  if (!gate) p.push('找不到彙總 job')
  else {
    if (!/name: 手機畫面比對（彙總）/.test(gate)) p.push('彙總檢查名稱要固定')
    if (!/needs: \[changes, ui-shots-mobile\]/.test(gate)) p.push('彙總要 needs changes 與手機組')
    if (!/if: always\(\)/.test(gate)) p.push('彙總要 if: always()（分片失敗時也要紅，不能被略過）')
    for (const [name, expr] of [['CHANGES', 'needs.changes.result'], ['RUN', 'needs.changes.outputs.run'], ['MOBILE', 'needs.ui-shots-mobile.result']]) {
      if (!new RegExp(`^ {10}${name}: \\$\\{\\{ ${expr.replaceAll('.', '\\.')} \\}\\}$`, 'm').test(gate)) p.push(`彙總的環境變數 ${name} 必須接到 \${{ ${expr} }}（不准寫死）`)
    }
    if (!/\[ "\$CHANGES" != "success" \]/.test(gate)) p.push('彙總：changes 結果必須是 success')
    if (!/\[ "\$RUN" = "true" \]/.test(gate) || !/\[ "\$MOBILE" = "success" \] \|\|/.test(gate)) p.push('彙總：run=true 時分片必須 success')
    if (!/\[ "\$RUN" = "false" \]/.test(gate) || !/\[ "\$MOBILE" = "skipped" \] \|\|/.test(gate)) p.push('彙總：run=false 時分片必須 skipped')
    if (!/else\n\s+echo "無法辨識的判斷輸出：\$RUN"\n\s+exit 1/.test(gate)) p.push('彙總：其他輸出值一律紅')
    if (!/沒動到共用畫面路徑，略過手機畫面比對/.test(gate)) p.push('彙總：略過時 log 要講明')
    if (/continue-on-error|\|\| true/.test(gate)) p.push('彙總不准吞掉失敗')
  }
  // 不再用 paths 篩選（每張 PR 都要有彙總檢查）；改由 changes job 判斷
  if (/^ {4}paths(-ignore)?:/m.test(activeLines(src))) p.push('workflow 不准有 paths 篩選（會讓彙總檢查在部分 PR 上缺席）')
  const changes = activeLines(jobText(src, 'changes'))
  if (!changes) p.push('找不到 changes job')
  else {
    if (!/\| node ci\/scope\.mjs\)/.test(changes)) p.push('changes 要呼叫 ci/scope.mjs 判斷範圍（路徑清單只寫在那一處）')
    if (/case "\$f" in/.test(changes)) p.push('changes 不准在 workflow 裡另寫一份路徑清單')
    if (!/effects: \$\{\{ steps\.diff\.outputs\.effects \}\}/.test(changes)) p.push('changes 要輸出 effects')
    if (!/emit true "範圍判斷腳本失敗/.test(changes)) p.push('changes：範圍判斷腳本失敗要當 run=true')
    if (!/fetch-depth: 2/.test(changes)) p.push('changes 要 fetch-depth: 2')
    if (!/if ! files=\$\(git -c core\.quotepath=false diff --no-renames --name-only/.test(changes) ||!/emit true "git diff 失敗/.test(changes)) p.push('changes：git 出錯要當 run=true')
    if (!/\[ "\$EVENT" != "pull_request" \]/.test(changes) || !/emit true "不是 pull_request/.test(changes)) p.push('changes：非 pull_request 一律 run=true')
    if (!/run: \$\{\{ steps\.diff\.outputs\.run \}\}/.test(changes)) p.push('changes 要輸出 run')
  }
  for (const key of ['ui-shots', 'ui-shots-mobile']) {
    const j = activeLines(jobText(src, key))
    if (!/needs: changes\n/.test(j)) p.push(`${key} 要 needs changes`)
    if (!/if: needs\.changes\.outputs\.run == 'true'/.test(j)) p.push(`${key} 要依 changes 輸出決定跑不跑`)
  }
  return p
}

test('#3251 手機畫面比對：目前的 workflow 通過守門', () => assert.deepEqual(mobileGateProblems(WF), []))

test('#3251 守門自我測試：拿掉或改鬆任一條件都要紅（改的是記憶體裡的文字，不碰檔案）', () => {
  const broken = (from, to) => { assert.ok(WF.includes(from), `找不到要改的段落：${from}`); return mobileGateProblems(WF.replace(from, to)).length }
  const M = '--page list --max-width 500 --shard ${{ matrix.shard }}/6 --strict --mobile-tolerance'
  assert.ok(broken(' --strict --mobile-tolerance', ' --mobile-tolerance') > 0, '拿掉 --strict')
  assert.ok(broken(RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]', 'self-hosted\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]') > 0, 'runs-on 寫死 self-hosted')
  assert.ok(broken(RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]', "${{ fromJSON(vars.UI_SHOTS_RUNS_ON || '\"ubuntu-24.04\"') }}\n    timeout-minutes: 45\n    strategy:") > 0, 'runs-on 拿掉 fork 的 PR 一律用 GitHub 機器的退路')
  assert.ok(broken(RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]', '[self-hosted, gcp-trial]\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]') > 0, 'runs-on 寫死 gcp-trial')
  assert.ok(broken(RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]', 'ubuntu-24.04\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]') > 0, 'runs-on 拿掉變數退路')
  assert.ok(broken('shard: [1, 2, 3, 4, 5, 6]\n    steps:\n      - name: 清掉上一次留在機器上的工作目錄與暫存\n        shell: bash\n        run: |\n          set -euo pipefail\n          find "$GITHUB_WORKSPACE" -mindepth 1 -delete', 'shard: [1, 2, 3, 4, 5, 6]\n    steps:\n      - name: 清掉上一次留在機器上的工作目錄與暫存\n        shell: bash\n        run: |\n          set -euo pipefail\n          true') > 0, '拿掉工作目錄清理')
  assert.ok(broken('--mobile-tolerance\n', '--pixel-tolerance 0.001\n') > 0, '容許值放寬且不用常數')
  assert.ok(broken('--mobile-tolerance\n', '--pixel-tolerance 0\n') > 0, '改回寫死的容許值')
  assert.ok(broken(M, M + ' --limit 60') > 0, '加 --limit')
  assert.ok(broken('--page list --max-width 500 --shard', '--shard') > 0, '拿掉 --page list --max-width 500')
  assert.ok(broken('--page list --max-width 500 --shard', '--page list --shard') > 0, '拿掉 --max-width 500')
  assert.ok(broken('--page list --max-width 500 --shard', '--max-width 500 --shard') > 0, '拿掉 --page list')
  assert.ok(broken('--page list --max-width 500 --shard', '--page m --shard') > 0, '改回舊手機頁 --page m')
  assert.ok(broken('--page list --max-width 500 --shard', '--page list --max-width 780 --shard') > 0, '寬度上限放寬')
  assert.ok(broken('    name: 手機畫面比對 ${{ matrix.shard }}/6\n', '    name: 手機畫面比對 ${{ matrix.shard }}/6\n    continue-on-error: true\n') > 0, '手機組 continue-on-error')
  assert.ok(broken(`needs: [changes, ui-shots-mobile]\n    if: always() && ${EVT} == 'pull_request'\n`, 'needs: [changes, ui-shots-mobile]\n') > 0, '彙總拿掉 always()')
  assert.ok(broken('[ "$MOBILE" = "success" ] ||', 'true ||') > 0, 'run=true 時不檢查分片成功')
  assert.ok(broken('[ "$MOBILE" = "skipped" ] ||', 'true ||') > 0, 'run=false 時不檢查分片略過')
  assert.ok(broken('是否跑比對：$RUN、手機分片結果：$MOBILE"\n          if [ "$CHANGES" != "success" ]', '是否跑比對：$RUN、手機分片結果：$MOBILE"\n          if false') > 0, '不檢查 changes 成功')
  assert.ok(broken('MOBILE: ${{ needs.ui-shots-mobile.result }}', 'MOBILE: success') > 0, 'MOBILE 寫死 success')
  assert.ok(broken('CHANGES: ${{ needs.changes.result }}\n          RUN:', 'CHANGES: success\n          RUN:') > 0, 'CHANGES 寫死 success')
  assert.ok(broken('RUN: ${{ needs.changes.outputs.run }}', 'RUN: false') > 0, 'RUN 寫死 false')
  assert.ok(broken('MOBILE: ${{ needs.ui-shots-mobile.result }}', 'MOBILE: ${{ needs.changes.result }}') > 0, 'MOBILE 接到別的 needs')
  assert.ok(broken('needs: [changes, ui-shots-mobile]', 'needs: ui-shots-mobile') > 0, '彙總沒等 changes')
  assert.ok(broken('echo "無法辨識的判斷輸出：$RUN"\n            exit 1', 'echo "無法辨識的判斷輸出：$RUN"') > 0, '未知輸出值不紅')
  assert.ok(broken('沒動到共用畫面路徑，略過手機畫面比對', '略過') > 0, '略過時沒講明')
  assert.ok(broken('[ "$RUN" = "false" ]', '[ "$RUN" = "no" ]') > 0, '拿掉 run=false 分支')
  assert.ok(broken('on:\n  pull_request:\n', "on:\n  pull_request:\n    paths:\n      - 'app/ui/**'\n") > 0, '加回 paths 篩選')
  assert.ok(broken('  changes:\n', '  changes-x:\n') > 0, '沒有 changes job')
  assert.ok(broken('node ci/scope.mjs)', 'cat)') > 0, 'changes 不呼叫範圍腳本')
  assert.ok(broken('emit true "範圍判斷腳本失敗，寧可多跑"', 'emit false "x"') > 0, '範圍腳本失敗當 false')
  assert.ok(broken('      effects: ${{ steps.diff.outputs.effects }}\n', '') > 0, 'changes 沒輸出 effects')

  const PR = ` && ${EVT} == 'pull_request'`
  assert.ok(broken(`    needs: changes\n    if: needs.changes.outputs.run == 'true'${PR}\n    runs-on: ${RUNS_ON}\n    timeout-minutes: 45\n    steps:`, '    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    steps:') > 0, '報告 job 沒 needs changes')
  assert.ok(broken('    name: 手機畫面比對 ${{ matrix.shard }}/6\n    needs: changes\n    if: needs.changes.outputs.run == \'true\'' + PR + '\n    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]', '    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]') > 0, '分片沒 needs changes')
  assert.ok(broken('手機畫面比對 ${{ matrix.shard }}/6\n    needs: changes\n    if: needs.changes.outputs.run == \'true\'' + PR + '\n    runs-on: ' + RUNS_ON + '\n    timeout-minutes: 45\n    strategy:\n      fail-fast: false\n      matrix:\n        shard: [1, 2, 3, 4, 5, 6]', "runs-on: " + RUNS_ON + "\n    timeout-minutes: 45\n    strategy:") > 0, '分片沒 if')
  assert.ok(broken('emit true "git diff 失敗，寧可多跑"', 'emit false "git diff 失敗"') > 0, 'git 出錯當 false')
  assert.ok(broken('emit true "不是 pull_request 事件，一律跑"', 'emit false "x"') > 0, '手動觸發不跑')
  assert.ok(broken('fetch-depth: 2\n\n      - uses: actions/setup-node', 'fetch-depth: 1\n\n      - uses: actions/setup-node') > 0, 'changes 淺 checkout')
  assert.ok(broken('shard: [1, 2, 3, 4, 5, 6]', 'shard: [1, 2, 3]') > 0, '分片少了')
})
