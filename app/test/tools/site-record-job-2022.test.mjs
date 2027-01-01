import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { loadWorkflow, asList, isMap } from '../helpers/workflow-model.mjs'
import { desktopRecord, linuxRecord, main, RETRY_INTERVAL_MS, RETRY_LIMIT } from '../../../release/ci_site_record.mjs'
import { draftFromChangelog, changelogSections } from '../../../release/site_record_check.mjs'
import { RELAY_URL } from '../../../shared/backend-config.mjs'

const root = new URL('../../../', import.meta.url)
const read = rel => fs.readFileSync(new URL(rel, root), 'utf8').replace(/\r\n/g, '\n')

const run = line => ['set -euo pipefail', line, ''].join('\n')
const pinned = (needs, timeout, middle, command) => ({
  needs,
  if: "vars.ASN_CI_PUBLISH == 'true'",
  'runs-on': 'ubuntu-24.04',
  'timeout-minutes': timeout,
  environment: 'site-record',
  permissions: { contents: 'read' },
  defaults: { run: { shell: 'bash' } },
  steps: [
    { uses: 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262', with: { 'persist-credentials': 'false' } },
    { uses: 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020', with: { 'node-version': '22' } },
    ...middle,
    { env: { ASN_SITE_RECORD_KEY: '${{ secrets.ASN_SITE_RECORD_KEY }}', ASN_SITE_RECORD_URL: '${{ vars.ASN_SITE_RECORD_URL }}', TAG: '${{ github.ref_name }}' }, run: run(command) },
  ],
})

const CASES = [
  {
    file: '.github/workflows/asn-release.yml',
    job: 'site-record',
    want: pinned(
      ['site-publish', 'site-draft'],
      '30',
      [
        { uses: 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093', with: { name: 'asn-site-draft', path: 'draft-in' } },
        { env: { TAG: '${{ github.ref_name }}' }, run: run('node release/wait_site_latest.mjs --version "${TAG#v}"') },
      ],
      'node release/ci_site_record.mjs --version "${TAG#v}" --draft draft-in/site-record-draft.json',
    ),
  },
  {
    file: '.github/workflows/asn-release-linux.yml',
    job: 'linux-site-record',
    want: pinned(
      'linux-site-publish',
      '45',
      [{ env: { TAG: '${{ github.ref_name }}' }, run: run('node release/wait_site_latest.mjs --version "${TAG#linux-v}" --linux') }],
      'node release/ci_site_record.mjs --version "${TAG#linux-v}" --linux',
    ),
  },
]

const problems = (src, file, id, want) => {
  const { wf, error } = loadWorkflow(src, file)
  assert.equal(error, undefined)
  const bad = []
  for (const k of ['env', 'defaults']) if (wf.doc[k] !== undefined) bad.push(`最上層不准 ${k}`)
  const job = wf.jobs[id]
  const got = job && { ...job, steps: asList(job.steps).map(s => (isMap(s) ? Object.fromEntries(Object.entries(s).filter(([k]) => k !== 'name')) : s)) }
  try { assert.deepStrictEqual(JSON.parse(JSON.stringify(got ?? null)), want) } catch (e) { bad.push(`${id} 和釘住的內容不同：${e.code}`) }
  for (const [other, j] of Object.entries(wf.jobs)) {
    if (other === id) continue
    const text = JSON.stringify(j)
    if (/ASN_SITE_RECORD_KEY/.test(text)) bad.push(`${other} 不准碰版本紀錄金鑰`)
    if (/"environment":"site-record"/.test(text)) bad.push(`${other} 不准掛 environment: site-record`)
  }
  return bad
}

for (const { file, job, want } of CASES) {
  test(`#2022 ${job}：休眠開關、獨立 environment、唯讀權限、金鑰只在寫入那一步，整個 job 和釘住的內容相同`, () => {
    assert.deepEqual(problems(read(file), file, job, want), [])
  })

  test(`#2022 ${job}：拿掉開關、換 environment、放大權限、多一步、金鑰或 environment 跑到別的 job 都會紅`, () => {
    const src = read(file)
    const at = src.indexOf(`\n  ${job}:\n`)
    assert.ok(at > 0)
    const head = src.slice(0, at)
    const body = src.slice(at)
    const inJob = (from, to) => { assert.ok(body.includes(from), from); return head + body.replace(from, () => to) }
    const bads = [
      inJob("    if: vars.ASN_CI_PUBLISH == 'true'\n", ''),
      inJob('environment: site-record', 'environment: release'),
      inJob('      contents: read\n', '      contents: write\n'),
      inJob('    steps:\n', '    steps:\n      - run: env\n'),
      inJob('persist-credentials: false', 'persist-credentials: true'),
      inJob('${{ vars.ASN_SITE_RECORD_URL }}', '${{ secrets.ASN_SITE_RECORD_URL }}'),
      head.replace('    steps:\n', '    steps:\n      - run: echo\n        env:\n          K: ${{ secrets.ASN_SITE_RECORD_KEY }}\n') + body,
      head.replace('    runs-on: ubuntu-24.04\n', '    environment: site-record\n    runs-on: ubuntu-24.04\n') + body,
    ]
    for (const [i, bad] of bads.entries()) assert.notDeepEqual(problems(bad, file, job, want), [], `壞例子 ${i}`)
  })
}

const changelog = read('app/CHANGELOG.md')
const latest = changelogSections(changelog)[0]
const { draft } = draftFromChangelog({ changelog, commit: 'e60016bc', version: latest.version })
const KEY = 'k'.repeat(64)
const reply = (status, body) => ({ ok: status === 200, status, text: async () => JSON.stringify(body) })
const call = async (argv, { status = 200, body = { ok: true, created: false }, env = { ASN_SITE_RECORD_KEY: KEY } } = {}) => {
  const sent = []
  const logs = []
  const code = await main(argv, {
    env,
    readFile: () => JSON.stringify(draft),
    fetchImpl: async (url, init) => { sent.push({ url, init }); return reply(status, body) },
    log: m => logs.push(m),
  })
  return { code, sent, logs: logs.join('\n') }
}

test('#2022 電腦版：現在 CHANGELOG 的草稿改成後台收的欄位（released_on、commit_sha），欄位都在後台清單內', () => {
  const record = desktopRecord(draft, latest.version)
  assert.deepEqual(record, { version: latest.version, released_on: latest.date, items: draft.items, platforms: ['官網'], commit_sha: 'e60016bc' })
  const accepted = /return \{ data: pick\(b, \[("version"[^\]]*)\]\) \}/.exec(read('supabase/functions/_shared/site_write.ts'))
  assert.ok(accepted)
  const fields = JSON.parse(`[${accepted[1]}]`)
  for (const k of [...Object.keys(record), ...Object.keys(linuxRecord(latest.version))]) assert.ok(fields.includes(k), k)
  assert.throws(() => desktopRecord(draft, '0.0.1'), /不是這次的/)
  assert.throws(() => desktopRecord({ ...draft, items: [] }, latest.version), /不合規則/)
})

test('#2022 寫入：打 site_record_write、金鑰只在專用標頭、不跟轉址；同版重跑是更新、照樣成功', async () => {
  const r = await call(['--version', latest.version, '--draft', 'x.json'])
  assert.equal(r.code, 0)
  assert.equal(r.sent.length, 1)
  assert.equal(r.sent[0].url, `${RELAY_URL}?action=site_record_write`)
  assert.equal(r.sent[0].init.method, 'POST')
  assert.equal(r.sent[0].init.redirect, 'error')
  assert.equal(r.sent[0].init.headers['x-site-record-key'], KEY)
  assert.doesNotMatch(r.sent[0].init.body + r.logs, new RegExp(KEY))
  assert.match(r.logs, /已更新/)
})

test('#2022 Linux：只送版號與 Linux，不蓋掉電腦版寫的日期、提交與條目', async () => {
  const r = await call(['--version', '9.9.9', '--linux'])
  assert.equal(r.code, 0)
  assert.deepEqual(JSON.parse(r.sent[0].init.body), { version: '9.9.9', platforms: ['Linux'] })
})

const MISSING = [400, { error: 'missing_fields', field: 'released_on' }]
const sequence = async (argv, replies) => {
  const sleeps = []
  const logs = []
  let sent = 0
  const code = await main(argv, {
    env: { ASN_SITE_RECORD_KEY: KEY },
    readFile: () => JSON.stringify(draft),
    fetchImpl: async () => reply(...replies[Math.min(sent++, replies.length - 1)]),
    sleep: async ms => { sleeps.push(ms) },
    log: m => logs.push(m),
  })
  return { code, sent, sleeps, logs: logs.join('\n') }
}

test('#2022 Linux 比電腦版早到：紀錄還沒寫好就自己等著重試，寫到就綠', async () => {
  const r = await sequence(['--version', '9.9.9', '--linux'], [MISSING, MISSING, [200, { ok: true, created: false }]])
  assert.deepEqual([r.code, r.sent, r.sleeps], [0, 3, [RETRY_INTERVAL_MS, RETRY_INTERVAL_MS]])
})

test('#2022 重試有上限，總等待放得進 job 的時限；其他錯誤與電腦版都不重試', async () => {
  const never = await sequence(['--version', '9.9.9', '--linux'], [MISSING])
  assert.deepEqual([never.code, never.sent, never.sleeps.length], [1, RETRY_LIMIT + 1, RETRY_LIMIT])
  assert.match(never.logs, /先讓電腦版的 site-record 成功/)
  const minutes = (RETRY_LIMIT * RETRY_INTERVAL_MS) / 60000
  const timeout = Number(loadWorkflow(read(CASES[1].file), CASES[1].file).wf.jobs[CASES[1].job]['timeout-minutes'])
  assert.ok(minutes >= 10 && minutes + 5 <= timeout, `${minutes}／${timeout}`)
  for (const other of [[401, { error: 'unauthorized' }], [400, { error: 'bad_request' }], [429, { error: 'rate_limited' }], [500, { error: 'internal' }], [200, {}]]) {
    const r = await sequence(['--version', '9.9.9', '--linux'], [other])
    assert.deepEqual([r.code, r.sent, r.sleeps.length], [1, 1, 0], JSON.stringify(other))
  }
  const desktop = await sequence(['--version', latest.version, '--draft', 'x.json'], [MISSING])
  assert.deepEqual([desktop.code, desktop.sent, desktop.sleeps.length], [1, 1, 0])
})

test('#2022 失敗要紅並寫進日誌：沒金鑰、用法錯、後台拒收、回應看不懂', async () => {
  const noKey = await call(['--version', '9.9.9', '--linux'], { env: {} })
  assert.deepEqual([noKey.code, noKey.sent.length], [1, 0])
  for (const argv of [[], ['--version', 'v1', '--linux'], ['--version', '9.9.9'], ['--version', '9.9.9', '--draft'], ['--version', '9.9.9', '--linux', 'x']]) {
    const r = await call(argv)
    assert.deepEqual([r.code, r.sent.length], [2, 0], argv.join(' '))
  }
  const limited = await call(['--version', '9.9.9', '--linux'], { status: 429, body: { error: 'rate_limited' } })
  assert.equal(limited.code, 1)
  assert.match(limited.logs, /429.*rate_limited/)
  const odd = await call(['--version', '9.9.9', '--linux'], { body: {} })
  assert.equal(odd.code, 1)
})
