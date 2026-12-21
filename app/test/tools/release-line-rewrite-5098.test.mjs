import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run, setup } from '../helpers/release-line-tag-rig.mjs'
import { rewriteIssue, rewriteRows } from '../../../release/line_rewrite.mjs'
import { prBody } from '../../../release/release_pr.mjs'
import { TAG_PREFIXES } from '../../../release/tag_check.mjs'
import { lineMilestone } from '../../../release/version_line.mjs'

const SECTIONS = '\n\n### 標題帶內部用語、沒進更新說明的單號\n- `改善：asn-cli 的 x` ← #11\n\n### 合併包有列、但找不到合併紀錄的單號\n#12（請人工確認要不要寫進更新說明）\n'

function listed(args, issues) {
  const at = args.indexOf('--state')
  const state = at < 0 ? 'open' : args[at + 1]
  const search = String(args[args.indexOf('--search') + 1] ?? '')
  const phrase = /^"(.*)" in:title$/.exec(search)?.[1]
  const hits = issues.filter(i => (state === 'all' || i.state === state.toUpperCase()) && phrase !== undefined && i.title.includes(phrase))
  return JSON.stringify(hits.map(({ number, title }) => ({ number, title })))
}

function withIssues(gh, { sections = true, issues = null, list = '[]', listStatus = 0, createStatus = 0 } = {}) {
  const wrapped = args => {
    if (args[0] === 'pr' && args[1] === 'view' && sections) {
      const r = gh(args)
      const pr = JSON.parse(r.stdout)
      return { ...r, stdout: JSON.stringify({ ...pr, body: pr.body + SECTIONS }) }
    }
    if (args[0] === 'issue' && args[1] === 'list') { wrapped.calls.push(args); return { status: listStatus, stdout: issues ? listed(args, issues) : list, stderr: listStatus ? 'boom' : '' } }
    if (args[0] === 'issue' && args[1] === 'create') { wrapped.calls.push(args); return { status: createStatus, stdout: '', stderr: createStatus ? 'no milestone' : '' } }
    return gh(args)
  }
  wrapped.calls = gh.calls
  return wrapped
}

const created = gh => gh.calls.filter(a => a[0] === 'issue' && a[1] === 'create')

test('#5098 發版線打齊標籤時，內文有內部用語或找不到合併紀錄的段落，就開「重寫更新說明」的單：列出條目、掛版本線里程碑', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const g = withIssues(gh)
    const r = run(git, g)
    assert.equal(r.status, 'tagged', r.text)
    const [made, ...more] = created(g)
    assert.equal(more.length, 0)
    assert.equal(made[made.indexOf('--milestone') + 1], lineMilestone('0.3.30'))
    assert.equal(made[made.indexOf('--title') + 1], '重寫 0.3.30 更新說明')
    const body = made[made.indexOf('--body') + 1]
    assert.match(body, /asn-cli 的 x.*#11/s)
    assert.match(body, /^- #12（/m)
    assert.match(r.text, /已開單「重寫 0\.3\.30 更新說明」/)
    assert.ok(g.calls.some(a => a[1] === 'close'))
  })
})

test('#5659 重寫更新說明的單掛那條線的里程碑，不寫死版號', () => {
  const calls = []
  const gh = args => { calls.push(args); return { status: 0, stdout: '[]', stderr: '' } }
  rewriteIssue({ gh, version: '0.9.2', number: 1, body: SECTIONS })
  const made = calls.find(a => a[1] === 'create')
  assert.equal(made[made.indexOf('--milestone') + 1], '0.9')
})

test('#5098 已有同名單不重開；查不到或開單失敗只寫進結果，照樣打標籤、關 PR', () => {
  for (const [opts, said] of [
    [{ issues: [{ number: 9, title: '重寫 0.3.30 更新說明', state: 'OPEN' }] }, /「重寫 0\.3\.30 更新說明」已有單，沒重開/],
    [{ issues: [{ number: 9, title: '重寫 0.3.30 更新說明', state: 'CLOSED' }] }, /「重寫 0\.3\.30 更新說明」已有單，沒重開/],
    [{ listStatus: 1 }, /查「重寫 0\.3\.30 更新說明」有沒有單失敗，沒開單/],
    [{ list: '<html>' }, /查「重寫 0\.3\.30 更新說明」有沒有單失敗，沒開單/],
    [{ list: '{}' }, /查「重寫 0\.3\.30 更新說明」有沒有單失敗，沒開單/],
    [{ list: 'null' }, /查「重寫 0\.3\.30 更新說明」有沒有單失敗，沒開單/],
    [{ createStatus: 1 }, /開重寫更新說明的單失敗：no milestone/],
  ]) {
    setup({ packs: 8 }, ({ git, gh }) => {
      const g = withIssues(gh, opts)
      const r = run(git, g)
      assert.equal(r.status, 'tagged', r.text)
      assert.match(r.text, said)
      assert.ok(g.calls.some(a => a[1] === 'close'))
      assert.equal(created(g).length, opts.createStatus ? 1 : 0)
    })
  }
})

test('#5098 沒有那兩段、或標籤還沒打齊，都不查也不開單', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const g = withIssues(gh, { sections: false })
    assert.equal(run(git, g).status, 'tagged')
    assert.ok(!g.calls.some(a => a[0] === 'issue'))
  })
  setup({ packs: 8 }, ({ git, gh, merges }) => {
    git(['push', '--quiet', 'origin', `${merges[0]}:refs/tags/android-v0.3.30`])
    const g = withIssues(gh)
    assert.equal(run(git, g).status, 'waiting')
    assert.ok(!g.calls.some(a => a[0] === 'issue'))
  })
})

test('#5098 內文是 CRLF 換行、標題行尾有空白，也收得到要重寫的條目', () => {
  const body = `起點：x${SECTIONS}\n### 必填檢查\n- [x] y`
  const crlf = body.replace(/\n/g, '\r\n').replace('### 標題帶內部用語、沒進更新說明的單號', '### 標題帶內部用語、沒進更新說明的單號  ')
  assert.equal(rewriteRows(body).length, 2)
  assert.deepEqual(rewriteRows(crlf), rewriteRows(body))
})

test('#5098 開線時寫進 PR 內文的兩段，段落名和這裡收的一致：真的 prBody 產生的條目都收得到', () => {
  const body = prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'a'.repeat(40), notes: [{ line: '改善：甲', numbers: [1] }], skipped: [], missing: [12], internal: [{ line: '改善：asn-cli 的 x', numbers: [11] }] })
  const rows = rewriteRows(body)
  assert.equal(rows.length, 2, body)
  assert.match(rows.join('\n'), /asn-cli 的 x.*#11/)
  assert.match(rows.join('\n'), /#12/)
  assert.equal(rewriteRows(prBody({ version: '0.3.30', previous: '0.3.29', lastTag: 'v0.3.29', sha: 'a'.repeat(40), notes: [{ line: '改善：甲', numbers: [1] }], skipped: [], missing: [] })).length, 0)
})

test('#5098 別版的單、名字只有一部分一樣的單，不算已經開過：照樣開', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const g = withIssues(gh, { issues: [{ number: 7, title: '重寫 0.3.29 更新說明', state: 'CLOSED' }, { number: 8, title: '重寫 0.3.30 更新說明（草稿）', state: 'OPEN' }] })
    const r = run(git, g)
    assert.match(r.text, /已開單「重寫 0\.3\.30 更新說明」/)
    assert.equal(created(g).length, 1)
  })
})

test('#5098 三個標籤打在同一個提交、只差一個被檢查擋下：不算打齊，不關 PR 也不開單', () => {
  const [held] = TAG_PREFIXES
  const tagCheck = tag => (tag.startsWith(held) ? { ok: false, problems: ['建置還沒過'] } : { ok: true, problems: [] })
  setup({ packs: 8 }, ({ git, gh }) => {
    const g = withIssues(gh)
    const r = run(git, g, { tagCheck })
    assert.equal(r.status, 'tagged', r.text)
    assert.equal(r.tagged.length, TAG_PREFIXES.length - 1, r.text)
    assert.match(r.waiting.join('；'), /建置還沒過/)
    assert.ok(!g.calls.some(a => a[0] === 'issue'), '只差一個標籤也不能當成打齊')
    assert.ok(!g.calls.some(a => a[1] === 'close'))
  })
})

test('#5098 只報告模式：標籤早就齊了，只說會開單，不查也不開、不關 PR', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const sha = JSON.parse(gh(['pr', 'view', '4300']).stdout).headRefOid
    for (const prefix of TAG_PREFIXES) git(['push', '--quiet', 'origin', `${sha}:refs/tags/${prefix}0.3.30`])
    const g = withIssues(gh)
    const r = run(git, g, { dryRun: true })
    assert.equal(r.status, 'closed', r.text)
    assert.match(r.text, /（只報告）會開單「重寫 0\.3\.30 更新說明」/)
    assert.ok(!g.calls.some(a => a[0] === 'issue'))
    assert.ok(!g.calls.some(a => a[1] === 'close'))
  })
})
