import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, stepsOf } from '../helpers/workflow-model.mjs'

const FILE = new URL('../../../.github/workflows/asn-linux-build.yml', import.meta.url)
const RUST = ['npm run test:rust', 'keystore::linux -- --ignored']
const MAIN = { event_name: 'push', head_ref: '' }
const MANUAL = { event_name: 'workflow_dispatch', head_ref: '' }
const PACK = { event_name: 'pull_request', head_ref: 'pack/auto-20261212-204729' }
const SINGLE = { event_name: 'pull_request', head_ref: 'fix/pack/something' }

const runs = (step, github) => {
  if (step.if === undefined) return true
  const cond = String(step.if).match(/^\$\{\{ (.+) \}\}$/)?.[1]
  assert.ok(cond, `條件寫法看不懂：${step.if}`)
  return Boolean(new Function('github', 'startsWith', 'needs', `return (${cond})`)(github, (s, p) => s.startsWith(p), { scope: { outputs: { rust: 'true' } } }))
}

const problems = src => {
  const job = loadWorkflow(src).wf.jobs['rust-test']
  const steps = stepsOf(job)
  const both = (step, github) => runs(job, github) && runs(step, github)
  const out = []
  for (const cmd of RUST) {
    const step = steps.find(s => String(s.run ?? '').includes(cmd))
    if (!step) { out.push(`少了 ${cmd}`); continue }
    if (!both(step, MAIN) || !both(step, MANUAL)) out.push(`主線沒有跑 ${cmd}`)
    if (!both(step, PACK)) out.push(`合併包沒有跑 ${cmd}`)
    if (both(step, SINGLE)) out.push(`單張 PR 不用跑 ${cmd}`)
  }
  return out
}

const read = () => fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')
const PACK_PART = "startsWith(github.head_ref, 'pack/')"

test('#2834 合併包與主線都跑 Rust 單元測試和金鑰庫整合測試，單張 PR 只編譯', () => {
  assert.deepEqual(problems(read()), [])
})

test('#2834 守門本身會紅：退回只在主線跑、換分支名、主線不跑、每張 PR 都跑', () => {
  const src = read()
  const conds = src.split('\n').filter(l => l.trim().startsWith('if:') && l.includes(PACK_PART)).map(l => l.trim())
  assert.equal(conds.length, 1, '找不到 rust-test 的條件，壞例子無從替換')
  const bad = to => problems(src.replaceAll(conds[0], () => to))
  assert.deepEqual(bad(conds[0].replace(` || ${PACK_PART}`, '')), RUST.map(c => `合併包沒有跑 ${c}`))
  assert.deepEqual(bad(conds[0].replace('pack/', 'x/')), RUST.map(c => `合併包沒有跑 ${c}`))
  assert.deepEqual(bad(`if: \${{ ${PACK_PART} }}`), RUST.map(c => `主線沒有跑 ${c}`))
  assert.deepEqual(bad('if: ${{ true }}'), RUST.map(c => `單張 PR 不用跑 ${c}`))
})

const OLD = "find target/debug/build -type f \\( -path '*/tauri-codegen-assets/*' -o -regex '.*/out/[0-9a-f]+' \\) -exec touch -d '2000-01-01' {} +"

test('同一個工作裡第二次叫 cargo test 之前，先把 Tauri 編譯途中寫出的檔（壓好的前端檔、檔名只有雜湊的那一個）改成舊時間，不然整份程式會重編一次', () => {
  const list = stepsOf(loadWorkflow(read()).wf.jobs['rust-test']).map(s => String(s.run ?? ''))
  const at = list.findIndex(r => r.includes('keystore::linux'))
  assert.ok(at > 0 && list.slice(0, at).some(r => /npm run test:rust/.test(r)), 'rust-test 找不到前一次 cargo test')
  assert.ok(list[at].startsWith(OLD + '\n'), 'rust-test 的金鑰庫測試之前沒有改時間')
})

const windowsProblems = src => {
  const { jobs } = loadWorkflow(src).wf
  const out = Object.keys(jobs).filter(n => n !== 'windows-check' && /windows-(latest|\d)/.test(String(jobs[n]['runs-on']))).map(n => `${n} 又另外占一台 Windows 機器，同一份測試程式會再編一次`)
  const job = jobs['windows-check'], steps = stepsOf(job)
  if (job['continue-on-error']) out.push('不准吞掉失敗：整個工作')
  const at = word => steps.findIndex(s => String(s.run ?? '').includes(word))
  const build = at('cargo test --locked --lib --no-run')
  if (build < 0) return [...out, '沒有先編好測試程式']
  if (String(steps[build].run).trim() !== `cargo test --locked --lib --no-run\n${OLD}`) out.push('編好之後沒有馬上改時間，後面每一步都會重編')
  const users = [at('settings:: quota_readers::'), at('real_schtasks_tests::'), at('windows_real_mux_restart')]
  if (users.some(i => i < build)) out.push('三組測試要齊，而且都排在編好之後')
  if (steps[users[0]]?.if !== undefined) out.push('單元測試不准有條件，會被略過')
  for (const i of users) if (!/^cargo test --locked --lib (-- settings::|[\w:]+ -- --ignored --test-threads=1 --nocapture$)/.test(String(steps[i]?.run ?? '').trim())) out.push(`要用編好的那一份，而且真的跑到：${steps[i]?.name}`)
  for (const s of users.slice(1).map(i => steps[i])) if (s && String(s.if) !== `\${{ !cancelled() && steps.${steps[build].id}.outcome == 'success' }}`) out.push(`前面的測試紅了，這一步也要跑：${s.name}`)
  for (const s of steps) {
    if (s['continue-on-error']) out.push(`不准吞掉失敗：${s.name}`)
    if (Object.keys(s.env ?? {}).some(k => /^(RUST|CARGO)/.test(k))) out.push(`換了編譯設定會重編：${s.name}`)
    if (/cargo test[^\n]* -j ?\d/.test(String(s.run ?? ''))) out.push(`不要限制同時編幾份：${s.name}`)
  }
  const wez = at('fetch-wezterm.mjs')
  if (wez < 0 || steps.slice(0, wez).some(s => /cargo (check|test)/.test(String(s.run ?? '')))) out.push('先取得 WezTerm 再編，之後才取得會讓整份程式重編')
  if (!/resources\\wezterm$/.test(String(steps[at('windows_real_mux_restart')]?.env?.ASN_WEZTERM_DIR))) out.push('mux 重啟沒有指到取得的 WezTerm')
  return out
}

test('#9306 Windows 的測試只編一次、只占一台機器：編好、改時間，三組測試共用', () => {
  assert.deepEqual(windowsProblems(read()), [])
})

test('#9306 守門本身會紅：又拆一台、不改時間、限制同時編幾份、紅了就不跑後面、先編才取得 WezTerm', () => {
  const src = read()
  const bad = (from, to, want) => {
    assert.ok(src.includes(from), `找不到要改的文字：${from}`)
    assert.ok(windowsProblems(src.replace(from, () => to)).some(p => p.includes(want)), want)
  }
  bad('  smoke-ui:\n', '  windows-real:\n    needs: scope\n    runs-on: windows-latest\n    steps:\n      - run: cargo test\n\n  smoke-ui:\n', '又另外占一台')
  bad(`          cargo test --locked --lib --no-run\n          ${OLD}\n`, '          cargo test --locked --lib --no-run\n', '沒有馬上改時間')
  bad('          cargo test --locked --lib --no-run\n', '          true\n', '沒有先編好')
  bad('cargo test --locked --lib -- settings::', 'cargo test --locked --lib -j 2 -- settings::', '不要限制同時編幾份')
  bad('bridge::handoff::real_schtasks_tests::', 'x::', '三組測試要齊')
  bad("        if: ${{ !cancelled() && steps.win-tests.outcome == 'success' }}\n", '', '這一步也要跑')
  bad("        if: ${{ !cancelled() && steps.win-tests.outcome == 'success' }}\n", '        continue-on-error: true\n', '不准吞掉失敗')
  bad('      - name: Windows 取得 WezTerm（自建 release、核對雜湊）\n', '      - run: cargo check\n\n      - name: Windows 取得 WezTerm（自建 release、核對雜湊）\n', '先取得 WezTerm')
  bad('  smoke-ui:\n', "  other:\n    needs: scope\n    runs-on: ${{ 'windows-latest' }}\n    steps:\n      - run: cargo test\n\n  smoke-ui:\n", '又另外占一台')
  bad('  windows-check:\n', '  windows-check:\n    continue-on-error: true\n', '不准吞掉失敗')
  bad('cargo test --locked --lib bridge::handoff', 'cargo test --release --locked --lib bridge::handoff', '要用編好的那一份')
  bad('windows_real_mux_restart -- --ignored', 'windows_real_mux_restart --', '真的跑到')
  bad('        env:\n          ASN_WEZTERM_DIR:', '        env:\n          RUSTFLAGS: -g\n          ASN_WEZTERM_DIR:', '換了編譯設定')
  bad('        run: "cargo test --locked --lib -- settings::', '        if: false\n        run: "cargo test --locked --lib -- settings::', '單元測試不准有條件')
  bad('ASN_WEZTERM_DIR: ${{ github.workspace }}', 'ASN_WEZTERM_OFF: ${{ github.workspace }}', '沒有指到取得的 WezTerm')
})
