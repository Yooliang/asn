// #2863 2b 守門：wezterm-build.yml 與自建腳本的寫入權限、觸發條件、順序，以及「只加不換」。行為測試在 wezterm-aarch64-release.test.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PRODUCT_SCRIPTS } from '../../../build/wezterm/wezterm-aarch64-release.mjs'
import { loadWorkflow, permsOf, stepsOf, topPermsProblems, usesProblems } from '../helpers/workflow-model.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const rd = p => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const WF = rd('.github/workflows/wezterm-build.yml')

// ---- 守門：workflow 與腳本 ----
const wf = loadWorkflow(WF, 'wezterm-build.yml').wf
const MAIN = "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main'"

const forbidden = text => [/--clobber/, /release\s+delete/, /delete-asset/, /['"]delete['"]/, /\bDELETE\b/].filter(re => re.test(text)).map(String)

test('#2863 守門：workflow 與自建腳本沒有覆蓋上傳、沒有刪 release 或資產的寫法', () => {
  const files = ['.github/workflows/wezterm-build.yml', ...fs.readdirSync(path.join(ROOT, 'build/wezterm')).filter(f => /^wezterm-.*\.(sh|mjs)$/.test(f)).map(f => `build/wezterm/${f}`)]
  assert.ok(files.includes('build/wezterm/wezterm-aarch64-release.mjs'))
  for (const f of files) assert.deepEqual(forbidden(rd(f)), [], f)
  assert.ok(forbidden('gh release upload x y --clobber').length && forbidden("gh(['release', 'delete-asset'])").length)
})

test('#2863 守門：寫入權限只給兩個發佈 job；頂層與 PR 會跑的 job 唯讀；條件固定', () => {
  assert.ok(wf)
  assert.deepEqual(topPermsProblems(wf), [])
  assert.deepEqual(usesProblems(wf), [])
  const write = { contents: 'write', 'id-token': 'write', attestations: 'write' }
  for (const [jobId, job] of Object.entries(wf.jobs)) {
    if (jobId === 'publish' || jobId === 'append-aarch64') assert.deepEqual(permsOf(job), write, jobId)
    else assert.ok(Object.values(permsOf(job) ?? {}).every(v => v === 'read'), `${jobId} 不能有寫入權限`)
  }
  // 預設 mode（publish，或 PR 沒有 inputs）下，發佈與演練的條件和原本相同
  assert.equal(wf.on.workflow_dispatch.inputs.mode.default, 'publish')
  assert.equal(wf.jobs.publish.if, `${MAIN} && inputs.mode != 'append-aarch64'`)
  assert.equal(wf.jobs['append-aarch64'].if, `${MAIN} && inputs.mode == 'append-aarch64'`)
  assert.equal(wf.jobs['publish-dryrun'].if, `\${{ !(${MAIN}) }}`)
})

test('#2863 守門：追加 job 的順序是核對 → attest → 上傳；ARM 與 x64 分開下載、artifact 名稱不相撞', () => {
  const steps = stepsOf(wf.jobs['append-aarch64'])
  const at = f => steps.findIndex(f)
  const c = at(s => /release\.mjs check /.test(s.run ?? '')), a = at(s => /attest-build-provenance@/.test(s.uses ?? '')), u = at(s => /release\.mjs upload /.test(s.run ?? ''))
  assert.ok(c >= 0 && a > c && u > a, `${c} ${a} ${u}`)
  assert.equal(steps[0].with['fetch-depth'], '0')
  for (const name of ['publish', 'publish-dryrun']) {
    const patterns = stepsOf(wf.jobs[name]).map(s => s.with?.pattern ?? s.with?.name).filter(Boolean)
    assert.deepEqual(patterns, ['wezterm-linux-*', 'wezterm-windows', 'wezterm-aarch64-*'], name)
  }
  const publish = JSON.stringify(wf.jobs.publish)
  assert.match(publish, /dist-aarch64\/\*\.tar\.xz dist-aarch64\/SHA256SUMS\.aarch64 dist-aarch64\/SOURCE\.aarch64\.txt/)
  assert.match(stepsOf(wf.jobs.publish).find(s => /attest/.test(s.uses ?? '')).with['subject-path'], /dist-aarch64\/\*\.tar\.xz/)
})

test('#2863 守門：attest 的對象釘死；追加 job 核對、attest、上傳用的是同一個資料夾', () => {
  const lines = s => String(s).split('\n').map(l => l.trim()).filter(Boolean)
  const subjects = job => stepsOf(wf.jobs[job]).filter(s => /attest-build-provenance@/.test(s.uses ?? '')).map(s => lines(s.with['subject-path']))
  assert.deepEqual(subjects('append-aarch64'), [['dist-aarch64/*.tar.xz']])
  assert.deepEqual(subjects('publish'), [['dist/*.tar.xz', 'dist/WezTerm-windows-*.zip', 'dist-aarch64/*.tar.xz']])
  const steps = stepsOf(wf.jobs['append-aarch64'])
  const dirOf = cmd => steps.map(s => new RegExp(`release\\.mjs ${cmd} (\\S+)`).exec(s.run ?? '')?.[1]).filter(Boolean)
  assert.deepEqual(dirOf('check'), ['dist-aarch64'])
  assert.deepEqual(dirOf('upload'), ['dist-aarch64'])
  assert.deepEqual(steps.filter(s => /download-artifact@/.test(s.uses ?? '')).map(s => s.with.path), ['dist-aarch64'])
})

test('#2863 守門：建置路徑用到的 wezterm 腳本都在零差異比對清單裡', () => {
  const sources = [JSON.stringify(wf.jobs['build-linux']), ...PRODUCT_SCRIPTS.map(f => rd(`build/wezterm/${f}`).replace(/^\s*#.*$/gm, ''))]
  const used = new Set(sources.flatMap(t => [...t.matchAll(/wezterm-[\w-]+\.sh/g)].map(m => m[0])))
  assert.deepEqual([...used].sort(), [...PRODUCT_SCRIPTS].sort())
})
