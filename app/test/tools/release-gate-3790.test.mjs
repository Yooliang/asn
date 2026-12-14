import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decideRelease, main, PACKS_PER_RELEASE, STOP_LABEL } from '../../../release/release_gate.mjs'
import { MAIN_MUST_PASS } from '../../../release/tag_check.mjs'

const appPack = number => ({ number, files: ['app/ui/lib/chat/bare-url.mjs', 'app/test/ui/version.test.mjs'] })
const quietPack = number => ({ number, files: ['app/test/ui/version.test.mjs', 'ci/scope.mjs', 'docs/BACKEND.md', '.github/workflows/asn-release.yml'] })
const packs = n => Array.from({ length: n }, (_, i) => appPack(4101 + i))
const ready = over => ({
  lastTag: 'v0.3.28',
  packs: packs(PACKS_PER_RELEASE),
  main: { problems: [] },
  backend: { state: 'none', files: [] },
  stop: { state: 'clear', holders: [] },
  ...over,
})
const stateOf = (result, name) => result.checks.find(c => c.name === name).state

test('#3790 條件都符合 → 會發', () => {
  assert.equal(decideRelease(ready()).release, true)
  assert.equal(decideRelease(ready({ backend: { state: 'deployed', files: ['supabase/functions/relay/index.ts'] } })).release, true)
})

test('#3790 包數：上一版之後不到 5 包不發', () => {
  assert.equal(PACKS_PER_RELEASE, 5)
  const r = decideRelease(ready({ packs: packs(4) }))
  assert.equal(r.release, false)
  assert.equal(stateOf(r, '合併包'), 'no')
})

test('#3790 只有測試、CI、文件的包不算數', () => {
  const r = decideRelease(ready({ packs: [...packs(4), quietPack(4200)] }))
  assert.equal(r.release, false)
  assert.match(r.checks[0].text, /算數的有 4 包.*不算的 #4200/)
})

test('#3790 主線紅或沒有結果不發', () => {
  for (const state of [{ problems: ['主線檢查「ASN 後端測試」失敗了'] }, undefined]) {
    assert.equal(decideRelease(ready({ main: state })).release, false)
  }
})

test('#3790 後台未部署或查不出來不發', () => {
  const files = ['supabase/functions/relay/index.ts']
  for (const state of ['not-deployed', 'unknown']) {
    assert.equal(decideRelease(ready({ backend: { state, files } })).release, false, state)
  }
})

test('#3790 喊停或查不到喊停不發', () => {
  for (const stop of [{ state: 'stopped', holders: [3790] }, { state: 'unknown', holders: [] }]) {
    assert.equal(decideRelease(ready({ stop })).release, false, stop.state)
  }
})

test('#3790 找不到上一版標籤不發', () => {
  assert.equal(decideRelease(ready({ lastTag: null })).release, false)
})

const SHA = 'a'.repeat(40)
function fakeRepo({ backend = [], held = [] } = {}) {
  const calls = []
  const git = args => {
    calls.push(args[0])
    if (args[0] === 'fetch') return ''
    if (args[0] === 'rev-parse') return `${SHA}\n`
    if (args[0] === 'tag') return 'v0.3.27\nv0.3.28\n'
    if (args[0] === 'log') {
      const rows = [1, 2, 3, 4, 5].map(i => `c${i}\tMerge pull request #${4100 + i} from Yooliang/pack/auto-${i}`)
      return [...rows, 'd1\tMerge pull request #4094 from Yooliang/release/0.3.28', 'd2\tMerge pull request #3962: fix(ui): 單張'].join('\n')
    }
    if (args.includes('supabase/functions')) return backend.map(f => `${f}\0`).join('')
    return 'app/ui/lib/chat/bare-url.mjs\0'
  }
  const gh = args => {
    calls.push(args[0])
    if (args[0] === 'api') return JSON.stringify(held.map(number => ({ number })))
    return JSON.stringify(MAIN_MUST_PASS.map((workflowName, i) => ({ workflowName, databaseId: i, status: 'completed', conclusion: 'success' })))
  }
  const out = []
  const code = main({ git, gh, log: s => out.push(s), warn: s => out.push(s) })
  return { code, text: out.join('\n'), calls }
}

test('#3790 指令只認合併包的合併提交，印出會發', () => {
  const r = fakeRepo({ backend: ['supabase/functions/_shared/device_pair_test.ts'] })
  assert.equal(r.code, 0)
  assert.match(r.text, /這次會發/)
  assert.match(r.text, /算數的有 5 包（#4101、#4102、#4103、#4104、#4105）/)
  assert.deepEqual([...new Set(r.calls)].sort(), ['api', 'diff', 'fetch', 'log', 'rev-parse', 'run', 'tag'])
})

test('#3790 指令：動到後台印無法確認、掛停發版標籤印出單號', () => {
  const r = fakeRepo({ backend: ['supabase/migrations/20261214000000_x.sql'], held: [3790] })
  assert.match(r.text, /這次不會發/)
  assert.match(r.text, /［無法確認］後台/)
  assert.ok(r.text.includes(`#3790 掛著「${STOP_LABEL}」`))
})

test('#3790 指令查不成時當作不會發並回非 0', () => {
  const out = []
  const code = main({ git: () => { throw new Error('斷線') }, gh: () => '', log: s => out.push(s), warn: s => out.push(s) })
  assert.equal(code, 2)
  assert.match(out.join('\n'), /當作這次不會發[\s\S]*斷線/)
})
