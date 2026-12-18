import { test } from 'node:test'
import assert from 'node:assert/strict'
import { run, setup } from '../helpers/release-line-tag-rig.mjs'
import { rewriteRows } from '../../../release/line_rewrite.mjs'
import { prBody } from '../../../release/release_pr.mjs'

const SECTIONS = '\n\n### 標題帶內部用語、沒進更新說明的單號\n- `改善：asn-cli 的 x` ← #11\n\n### 合併包有列、但找不到合併紀錄的單號\n#12（請人工確認要不要寫進更新說明）\n'

function withIssues(gh, { sections = true, list = '[]', listStatus = 0, createStatus = 0 } = {}) {
  const wrapped = args => {
    if (args[0] === 'pr' && args[1] === 'view' && sections) {
      const r = gh(args)
      const pr = JSON.parse(r.stdout)
      return { ...r, stdout: JSON.stringify({ ...pr, body: pr.body + SECTIONS }) }
    }
    if (args[0] === 'issue' && args[1] === 'list') { wrapped.calls.push(args); return { status: listStatus, stdout: list, stderr: listStatus ? 'boom' : '' } }
    if (args[0] === 'issue' && args[1] === 'create') { wrapped.calls.push(args); return { status: createStatus, stdout: '', stderr: createStatus ? 'no milestone' : '' } }
    return gh(args)
  }
  wrapped.calls = gh.calls
  return wrapped
}

const created = gh => gh.calls.filter(a => a[0] === 'issue' && a[1] === 'create')

test('#5098 發版線打齊標籤時，內文有內部用語或找不到合併紀錄的段落，就開「重寫更新說明」的單：列出條目、掛 0.3', () => {
  setup({ packs: 8 }, ({ git, gh }) => {
    const g = withIssues(gh)
    const r = run(git, g)
    assert.equal(r.status, 'tagged', r.text)
    const [made, ...more] = created(g)
    assert.equal(more.length, 0)
    assert.equal(made[made.indexOf('--milestone') + 1], '0.3')
    assert.equal(made[made.indexOf('--title') + 1], '重寫 0.3.30 更新說明')
    const body = made[made.indexOf('--body') + 1]
    assert.match(body, /asn-cli 的 x.*#11/s)
    assert.match(body, /^- #12（/m)
    assert.match(r.text, /已開單「重寫 0\.3\.30 更新說明」/)
    assert.ok(g.calls.some(a => a[1] === 'close'))
  })
})

test('#5098 已有同名單不重開；查不到或開單失敗只寫進結果，照樣打標籤、關 PR', () => {
  for (const [opts, said] of [
    [{ list: JSON.stringify([{ number: 9, title: '重寫 0.3.30 更新說明' }]) }, /「重寫 0\.3\.30 更新說明」已有單，沒重開/],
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
