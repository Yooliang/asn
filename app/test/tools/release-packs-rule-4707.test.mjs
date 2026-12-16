import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectFacts, decideRelease, MIN_RELEASE_GAP_MS, PACKS_NO_WAIT_ABOVE, PACKS_PER_RELEASE } from '../../../release/release_gate.mjs'
import { main as releasePr } from '../../../release/release_pr.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const rules = fs.readFileSync(path.join(ROOT, 'docs/開發紀律.md'), 'utf8')

test('#4707 發版門檻是合併包數，守則八.9 與程式寫同一個數字', () => {
  assert.equal(PACKS_PER_RELEASE, 5)
  assert.ok(rules.includes(`滿 ${PACKS_PER_RELEASE} 個就發一版`), '守則八.9 要寫滿幾個合併包發一版，數字與 PACKS_PER_RELEASE 一致')
  assert.ok(rules.includes('PACKS_PER_RELEASE'), '守則要指到門檻寫在哪裡')
})

const TAGGED = Date.UTC(2026, 11, 16, 8)
const MINUTE = 60000
const decide = (count, minutes, over = {}) => decideRelease({
  lastTag: 'v0.3.34',
  lastTagAt: TAGGED,
  now: TAGGED + minutes * MINUTE,
  packs: Array.from({ length: count }, (_, i) => ({ number: 4701 + i, files: ['app/ui/lib/chat/bare-url.mjs'] })),
  main: { problems: [] },
  backend: { state: 'none', files: [] },
  stop: { state: 'clear', holders: [] },
  ...over,
})

test('#4707 滿 5 包但距上一版沒超過 2 小時不發', () => {
  for (const minutes of [1, 119, 120]) {
    const r = decide(5, minutes)
    assert.equal(r.release, false, `${minutes} 分鐘`)
    assert.match(r.checks[0].text, /還沒超過 2 小時/)
  }
})

test('#4707 滿 5 包且超過 2 小時就發', () => {
  assert.equal(decide(5, 121).release, true)
  assert.equal(decide(8, 121).release, true)
  assert.equal(decide(8, 60).release, false)
})

test('#4707 超過 8 包不等 2 小時', () => {
  assert.equal(decide(9, 1).release, true)
})

test('#4707 不滿 5 包過了 2 小時也不發', () => {
  assert.equal(decide(4, 600).release, false)
})

test('#4707 讀不到上一版標籤時間就停下並講原因；超過 8 包用不到時間', () => {
  for (const over of [{ lastTagAt: undefined }, { now: undefined }]) {
    const r = decide(5, 600, over)
    assert.equal(r.release, false)
    assert.equal(r.checks[0].state, 'unknown')
    assert.match(r.checks[0].text, /讀不到上一版 v0\.3\.34 的標籤時間/)
  }
  assert.equal(decide(9, 600, { lastTagAt: undefined }).release, true)
})

test('#4707 版本 PR 那一輪讀不到標籤時間就回失敗，照現有失敗通知走', () => {
  const sha = 'a'.repeat(40)
  const git = args => {
    if (args[0] === 'rev-parse') return `${sha}\n`
    if (args[0] === 'ls-remote') return `${'b'.repeat(40)}\trefs/tags/v0.3.34\n`
    if (args[0] === 'show') throw new Error('壞掉的提交物件')
    if (args[0] === 'log') return [1, 2, 3, 4, 5].map(i => `c${i}\tMerge pull request #${i} from Yooliang/pack/auto-${i}`).join('\n')
    if (args[0] === 'diff') return args.includes('supabase/functions') ? '' : 'app/ui/a.mjs\0'
    return ''
  }
  const out = []
  const code = releasePr([], { git, gh: () => '[]', log: s => out.push(s), warn: s => out.push(s), now: new Date(TAGGED + 600 * MINUTE) })
  assert.equal(code, 1)
  assert.match(out.join('\n'), /版本 PR 沒開成[\s\S]*讀不到上一版 v0\.3\.34 的標籤時間/)
})

test('#4707 時間從標籤指到的提交讀，由外面傳進目前時間', () => {
  const git = args => {
    if (args[0] === 'rev-parse') return `${'a'.repeat(40)}\n`
    if (args[0] === 'ls-remote') return `${'b'.repeat(40)}\trefs/tags/v0.3.34\n`
    if (args[0] === 'show') {
      assert.equal(args.at(-1), `${'b'.repeat(40)}^{commit}`)
      return `${TAGGED / 1000}\n`
    }
    return ''
  }
  const facts = collectFacts({ git, gh: () => '[]', now: TAGGED + MINUTE })
  assert.equal(facts.lastTagAt, TAGGED)
  assert.equal(facts.now, TAGGED + MINUTE)
})

test('#4707 守則寫的間隔與例外包數和程式一致', () => {
  assert.ok(rules.includes(`超過 ${MIN_RELEASE_GAP_MS / 3600000} 小時`))
  assert.ok(rules.includes(`超過 ${PACKS_NO_WAIT_ABOVE} 包就不等間隔`))
  assert.ok(!rules.includes('就發一版，不看時間'))
})

test('#4707 守則不再有整點發版的說法', () => {
  for (const stale of ['每 8 小時發一版', '0、8、16 點', '打標籤前兩小時', '不等整點另外發']) {
    assert.ok(!rules.includes(stale), `守則還留著舊說法：${stale}`)
  }
})

test('#4707 開發版線那一輪讀不到標籤時間也回失敗並講原因', () => {
  const sha = 'a'.repeat(40)
  const git = args => {
    if (args[0] === 'rev-list') return `${sha}\n`
    if (args[0] === 'ls-remote') return `${'b'.repeat(40)}\trefs/tags/v0.3.34\n`
    if (args[0] === 'show') throw new Error('壞掉的提交物件')
    if (args[0] === 'log') return [1, 2, 3, 4, 5].map(i => `c${i}\tMerge pull request #${i} from Yooliang/pack/auto-${i}`).join('\n')
    if (args[0] === 'diff') return args.includes('supabase/functions') ? '' : 'app/ui/a.mjs\0'
    return ''
  }
  const gh = args => (String(args[1]).includes('/releases/tags/') ? '{"draft":false}' : '[]')
  const out = []
  const code = releasePr(['--release-line'], { git, gh, log: s => out.push(s), warn: s => out.push(s), now: new Date(TAGGED + 600 * MINUTE) })
  assert.equal(code, 1)
  assert.match(out.join('\n'), /發版線沒開成[\s\S]*讀不到上一版 v0\.3\.34 的標籤時間/)
})
