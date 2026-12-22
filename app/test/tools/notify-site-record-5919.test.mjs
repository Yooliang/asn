import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { loadWorkflow, parseFailure, needsOf, permsOf, envNameOf, hasKeyDeep, secretsOf, stepsOf, textOf, sorted } from '../helpers/workflow-model.mjs'

const RELEASE = '.github/workflows/asn-release.yml'
const release = fs.readFileSync(new URL(`../../../${RELEASE}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const JOB = 'notify-site-record'
const MAIN_NOTIFY_NEEDS = ['guard', 'desktop', 'attest', 'install-check', 'site-draft']
const IF = "${{ always() && (needs.site-record.result == 'failure' || needs.site-record.result == 'cancelled') }}"
const LINE = '官網版本紀錄沒寫成（可能是官網 latest.json 逾時沒上線），請看這次 run'
const COMMENT_STEP = '在發版紀錄 issue 留言'
const RUN_URL = 'https://github.com/Yooliang/asn/actions/runs/5919'

const runsOn = (expr, result) => {
  const m = /^\$\{\{ always\(\) && \((.+)\) \}\}$/.exec(expr)
  return Boolean(m) && m[1].split(' || ').some(c => c === `needs.site-record.result == '${result}'`)
}

const problems = raw => {
  const { wf, error } = loadWorkflow(raw, RELEASE)
  if (error) return [error]
  const bad = []
  const jobs = wf.jobs
  const notify = jobs.notify
  if (needsOf(notify).includes('site-record')) bad.push('notify 不准等 site-record：會拖到簽章、發佈之後才通知')
  if (needsOf(notify).join() !== MAIN_NOTIFY_NEEDS.join()) bad.push(`notify 的 needs 要維持 ${MAIN_NOTIFY_NEEDS.join('、')}`)
  if (notify?.if !== 'always()') bad.push('notify 要維持 if: always()')
  const j = jobs[JOB]
  if (!j) return [...bad, `缺 ${JOB} 工作`]
  if (needsOf(j).join() !== 'site-record') bad.push(`${JOB} 的 needs 要剛好是 site-record`)
  if (j.if !== IF) bad.push(`${JOB} 只在 site-record 失敗或被取消時跑：if 要是 ${IF}`)
  if (sorted(permsOf(j) ?? {}) !== 'contents: read, issues: write') bad.push(`${JOB} 的權限只能是 contents: read、issues: write`)
  if (envNameOf(j) !== null || hasKeyDeep(j, 'environment')) bad.push(`${JOB} 不准掛 environment`)
  if (secretsOf(j).length || /secrets\./.test(textOf(j))) bad.push(`${JOB} 不准用 secrets`)
  if (j.env !== undefined) bad.push(`${JOB} 不准在 job 層放 env`)
  if (String(j['timeout-minutes']) !== '20') bad.push(`${JOB} 的 timeout-minutes 要是 20`)
  const steps = stepsOf(j)
  if (steps.length !== 2 || steps.some(s => s.uses !== undefined)) bad.push(`${JOB} 只准兩個 run 步驟（組文字、留言），不用 action`)
  if (!String(steps[0]?.run ?? '').includes(LINE)) bad.push(`${JOB} 的通知文字要有固定句：${LINE}`)
  const mine = steps.find(({ name: stepName }) => stepName === COMMENT_STEP)
  const theirs = stepsOf(notify).find(({ name: stepName }) => stepName === COMMENT_STEP)
  if (!mine || !theirs || JSON.stringify(mine) !== JSON.stringify(theirs)) bad.push(`${JOB} 的「${COMMENT_STEP}」要和 notify 的一模一樣`)
  return bad
}

const strict = src => { assert.equal(parseFailure(problems(src)), undefined, '壞例子本身要是合法的 YAML'); return src }
const red = (src, re) => problems(strict(src)).some(m => re.test(m))
const mutate = (from, to) => { assert.ok(release.includes(from), `壞例子的替換目標不存在：${from}`); return release.replace(from, () => to) }
const jobOf = () => loadWorkflow(release, RELEASE).wf.jobs[JOB]

test('#5919 workflow：notify 的 needs 照舊不含 site-record（提醒要在簽章前出現）；另有 notify-site-record 接在 site-record 之後', () => {
  const jobs = loadWorkflow(release, RELEASE).wf.jobs
  assert.deepEqual(needsOf(jobs.notify), MAIN_NOTIFY_NEEDS)
  assert.equal(jobs.notify.if, 'always()')
  assert.deepEqual(needsOf(jobs[JOB]), ['site-record'])
  assert.deepEqual(problems(release), [])
})

test('#5919 notify-site-record：只在 site-record 失敗或被取消時跑，成功或略過都不跑', () => {
  assert.equal(jobOf().if, IF)
  assert.deepEqual(['failure', 'cancelled', 'success', 'skipped'].map(r => runsOn(jobOf().if, r)), [true, true, false, false])
})

test('#5919 notify-site-record：權限只有 contents: read、issues: write；沒有 environment、secrets、job 層 env；20 分鐘', () => {
  const j = jobOf()
  assert.deepEqual(permsOf(j), { contents: 'read', issues: 'write' })
  assert.equal(envNameOf(j), null)
  assert.equal(hasKeyDeep(j, 'environment'), false)
  assert.deepEqual(secretsOf(j), [])
  assert.doesNotMatch(textOf(j), /secrets\./)
  assert.equal(j.env, undefined)
  assert.equal(String(j['timeout-minutes']), '20')
})

test('#5919 留言步驟和 notify 的同一份；文字是固定句加 run 連結，外部值只從 env 進來', () => {
  const [build, comment] = stepsOf(jobOf())
  const notifyComment = stepsOf(loadWorkflow(release, RELEASE).wf.jobs.notify).find(({ name: stepName }) => stepName === COMMENT_STEP)
  assert.deepEqual(comment, notifyComment)
  assert.ok(build.run.includes(LINE))
  assert.doesNotMatch(build.run, /\$\{\{/)
  assert.deepEqual(Object.keys(build.env).sort(), ['RUN_URL', 'TAG'])
  assert.equal(build.env.RUN_URL, '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}')
  assert.equal(build.env.TAG, '${{ github.ref_name }}')
})

test('#5919 實跑兩個步驟：寫出固定句與 run 連結；沒設 issue 或留言失敗都不讓工作紅，只寫 step summary', t => {
  if (spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).status !== 0) { t.skip('沒有 bash'); return }
  const [build, comment] = stepsOf(jobOf())
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asn-5919-'))
  try {
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(bin)
    fs.writeFileSync(path.join(bin, 'gh'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 })
    const summary = path.join(dir, 'summary.md')
    const base = { PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: summary, GITHUB_REPOSITORY: 'Yooliang/asn' }
    const run = (script, env) => spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { ...base, ...env } })
    assert.equal(run(build.run, { TAG: 'v0.4.6', RUN_URL }).status, 0)
    const body = `v0.4.6：${LINE}\nrun：${RUN_URL}\n`
    assert.equal(fs.readFileSync(path.join(dir, 'notify.md'), 'utf8'), body)
    assert.equal(fs.readFileSync(summary, 'utf8'), body)
    assert.equal(run(comment.run, { ISSUE: '' }).status, 0)
    assert.match(fs.readFileSync(summary, 'utf8'), /沒有設定 ASN_RELEASE_ISSUE/)
    assert.equal(run(comment.run, { ISSUE: '123' }).status, 0)
    assert.match(fs.readFileSync(summary, 'utf8'), /留言到發版紀錄 issue 失敗/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('#5919 壞例子：notify 改等 site-record、拿掉 always()、略過也跑、加權限或 environment 或 secrets、拿掉工作，都會紅', () => {
  const head = `  notify-site-record:\n    needs: site-record\n    if: ${IF}\n`
  assert.ok(red(mutate('      - site-draft\n    if: always()', '      - site-draft\n      - site-record\n    if: always()'), /notify 不准等 site-record/))
  assert.ok(red(mutate(head, head.replace(IF, "${{ needs.site-record.result == 'failure' || needs.site-record.result == 'cancelled' }}")), /只在 site-record 失敗或被取消時跑/))
  assert.ok(red(mutate(head, head.replace(IF, 'always()')), /只在 site-record 失敗或被取消時跑/))
  assert.ok(red(mutate(head, head.replace("'cancelled'", "'skipped'")), /只在 site-record 失敗或被取消時跑/))
  assert.ok(red(mutate(head, head.replace('needs: site-record', 'needs: site-publish')), /needs 要剛好是 site-record/))
  assert.ok(red(mutate(head, `${head}    environment: release\n`), /不准掛 environment/))
  assert.ok(red(mutate(head, `${head}    env:\n      K: \${{ secrets.ASN_X }}\n`), /不准用 secrets|job 層放 env/))
  const at = release.indexOf(`\n${head}`)
  assert.ok(at > 0)
  const job = release.slice(at)
  const inJob = (from, to) => { assert.ok(job.includes(from), from); return release.slice(0, at) + job.replace(from, () => to) }
  assert.ok(red(inJob('      issues: write\n', '      issues: write\n      actions: write\n'), /權限只能是/))
  assert.ok(red(inJob(LINE, '官網版本紀錄有問題'), /固定句/))
  assert.ok(red(inJob('--body-file "$RUNNER_TEMP/notify.md"; then', '--body-file "$RUNNER_TEMP/notify.md" || exit 1; then'), /一模一樣/))
  assert.ok(red(release.slice(0, at) + '\n', /缺 notify-site-record 工作/))
})
