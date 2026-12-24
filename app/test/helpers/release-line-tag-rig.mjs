import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { IDENT, behindOthers, listedByGh, withRepo } from './release-line-repo.mjs'
import { main } from '../../../release/release_pr.mjs'
import { lineTagOnce } from '../../../release/release_auto.mjs'
import { lineTitleOf } from '../../../release/release_line.mjs'
import { COMMIT_PATHS } from '../../../release/release-tag.mjs'
import { MAIN_LINE_MUST_PASS } from '../../../release/tag_check.mjs'

export const spawnGit = cwd => args => {
  const r = spawnSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

export function openLine(git, gh) {
  const out = []
  const code = main(['--release-line'], { git, gh, log: m => out.push(m), warn: m => out.push(m), now: new Date('2026-12-15T20:00:00Z'), floor: '0.0.0' })
  assert.equal(code, 0)
  assert.ok(gh.body, out.join('\n'))
  return gh.body
}

export function lineGh({ git, body, labels = [], draft = true, author = 'bot', tagsFail = false, noLinux = false, cross = false, tipChecks = null }) {
  const calls = []
  const view = version => {
    git(['fetch', '--quiet', 'origin', `release/${version}`])
    const tip = git(['rev-parse', 'FETCH_HEAD']).trim()
    const start = git(['rev-parse', 'FETCH_HEAD^']).trim()
    return { number: 4300, state: 'OPEN', title: lineTitleOf(version), isDraft: draft, isCrossRepository: cross, author: { login: author }, headRefName: `release/${version}`, headRefOid: tip, labels, body: body ?? `起點：${start}`, files: COMMIT_PATHS.map(path => ({ path })), patch: git(['diff', '--no-color', start, tip]) }
  }
  const gh = args => {
    calls.push(args)
    const ok = stdout => ({ status: 0, stdout, stderr: '' })
    if (args[0] === 'api' && args[1] === 'user') return ok('bot\n')
    if (args[0] === 'api') return ok('[]')
    if (args[0] === 'run' && tipChecks && args[args.indexOf('--commit') + 1] === gh.tip) return ok(JSON.stringify(tipChecks.map((c, i) => ({ databaseId: 100 + i, createdAt: '2026-12-16T00:00:00Z', attempt: 1, ...c }))))
    if (args[0] === 'run') return ok(JSON.stringify(MAIN_LINE_MUST_PASS.filter(n => !(noLinux && n === 'ASN Linux 建置')).map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: 'completed', conclusion: 'success', createdAt: '2026-12-15T00:00:00Z', attempt: 1 }))))
    if (args[0] === 'issue') return ok('[]')
    if (args[0] === 'pr' && args[1] === 'list') return ok(JSON.stringify(listedByGh(args, behindOthers(gh.open ? [{ number: 4300, headRefName: gh.open, isCrossRepository: cross, title: lineTitleOf(gh.open.slice('release/'.length)) }] : []))))
    if (args[0] === 'pr' && args[1] === 'view') return ok(JSON.stringify(view(gh.version)))
    if (args[0] === 'pr' && args[1] === 'diff') return ok(view(gh.version).patch)
    if (args[0] === 'pr' && args[1] === 'close') return ok('')
    return { status: 1, stdout: '', stderr: 'unexpected ' + args.join(' ') }
  }
  gh.calls = calls
  return gh
}

export const createGh = ({ published = ['v0.3.29'], drafts = [] } = {}) => {
  const gh = args => {
    if (args[0] === 'run') return JSON.stringify(MAIN_LINE_MUST_PASS.map((workflowName, i) => ({ databaseId: i + 1, workflowName, status: 'completed', conclusion: 'success', createdAt: '2026-12-15T00:00:00Z', attempt: 1 })))
    if (args[0] === 'api' && /releases\/tags/.test(args[1])) {
      const tag = args[1].split('/').pop()
      if (drafts.includes(tag)) return JSON.stringify({ draft: true })
      if (published.includes(tag)) return JSON.stringify({ draft: false })
      throw Object.assign(new Error('gh: Not Found (HTTP 404)'), { stderr: 'gh: Not Found (HTTP 404)' })
    }
    if (args[0] === 'api') return '[]'
    if (args[1] === 'list') return '[]'
    gh.body = fs.readFileSync(args[args.indexOf('--body-file') + 1], 'utf8')
    return 'https://github.com/Yooliang/asn/pull/4300\n'
  }
  return gh
}

export const remoteTagList = git => git(['ls-remote', '--tags', 'origin']).split('\n').filter(l => l && !l.includes('^{}')).map(l => l.split('refs/tags/')[1])

export const run = (git, gh, extra = {}) => lineTagOnce({ git: spawnGit(git(['rev-parse', '--show-toplevel']).trim()), gh, log: () => {}, authors: ['bot'], ...extra })

export function setup(opts, body) {
  withRepo(opts, ctx => {
    const body0 = openLine(ctx.git, createGh())
    const gh = lineGh({ git: ctx.git, body: body0, ...(opts.lineGh ?? {}) })
    gh.open = 'release/0.3.30'
    gh.version = '0.3.30'
    body({ ...ctx, gh })
  })
}
