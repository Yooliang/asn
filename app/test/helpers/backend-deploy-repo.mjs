import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CLI_ENTRY, main, PGLITE_VERSION, PROJECT_REF, SUPABASE_VERSION, TOOLS_DIR } from '../../../release/backend_deploy.mjs'
import { collectFacts, decideRelease, PACKS_PER_RELEASE } from '../../../release/release_gate.mjs'
import { MAIN_MUST_PASS } from '../../../release/tag_check.mjs'

export const gitIn = cwd => args => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z' } })

export const M1 = 'supabase/migrations/20260101000000_one.sql'
export const M2 = 'supabase/migrations/20260102000000_two.sql'
export const M3 = 'supabase/migrations/20260103000000_three.sql'
export const DOWN = 'supabase/rollback/20260102000000_two_down.sql'
export const RELAY = 'supabase/functions/relay/index.ts'

export function installTools(write) {
  write(`${TOOLS_DIR}/node_modules/@electric-sql/pglite/package.json`, JSON.stringify({ version: PGLITE_VERSION }))
  write(`${TOOLS_DIR}/node_modules/supabase/package.json`, JSON.stringify({ version: SUPABASE_VERSION }))
  write(CLI_ENTRY, '')
}

export const removePglite = work => fs.rmSync(path.join(work, TOOLS_DIR, 'node_modules', '@electric-sql'), { recursive: true })

export async function withRepo(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-record-4143-'))
  try {
    gitIn(dir)(['init', '--quiet', '--bare', '--initial-branch=main', 'origin.git'])
    gitIn(dir)(['clone', '--quiet', 'origin.git', 'work'])
    const work = path.join(dir, 'work')
    const git = gitIn(work)
    const write = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true })
      fs.writeFileSync(path.join(work, file), text)
    }
    const commit = (files, push = true) => {
      for (const [file, text] of Object.entries(files)) write(file, text)
      git(['add', '.'])
      git(['commit', '--quiet', '-m', 'change'])
      if (push) git(['push', '--quiet', 'origin', 'main'])
      return git(['rev-parse', 'HEAD']).trim()
    }
    git(['checkout', '--quiet', '-B', 'main'])
    const first = commit({ '.gitignore': 'node_modules/\nsupabase/.temp/\n', [M1]: 'select 1;', [RELAY]: 'export const v = 1' })
    write('supabase/.temp/project-ref', PROJECT_REF)
    installTools(write)

    const deploy = async (argv, { fail, status = 401, now } = {}) => {
      const commands = []
      const probes = []
      const out = []
      const code = await main({
        argv,
        cwd: work,
        run: command => {
          commands.push(command)
          if (fail && command.includes(fail)) throw new Error(`假指令失敗：${command}`)
        },
        probe: async url => {
          probes.push(url)
          return status
        },
        ...(now && { now }),
        log: s => out.push(s),
        warn: s => out.push(s),
      })
      return { code, commands, probes, text: out.join('\n') }
    }
    const records = side => git(['ls-remote', '--refs', '--tags', 'origin']).split('\n')
      .flatMap(line => {
        const hit = new RegExp(`^([0-9a-f]+)\\trefs/tags/backend-${side}/[^/]+/(start|done)$`).exec(line)
        return hit ? [`${hit[2]}:${hit[1]}`] : []
      })
    const baseline = async () => {
      for (const side of ['db', 'fn']) assert.equal((await deploy([side, '--record-only'])).code, 0, side)
    }
    const gate = () => {
      const facts = collectFacts({
        git,
        gh: args => args[0] === 'api' ? '[]' : JSON.stringify(MAIN_MUST_PASS.map((workflowName, i) => ({ workflowName, databaseId: i, status: 'completed', conclusion: 'success' }))),
      })
      const enough = Array.from({ length: PACKS_PER_RELEASE }, (_, i) => ({ number: i, files: ['app/ui/a.mjs'] }))
      return { state: facts.backend.state, release: decideRelease({ ...facts, packs: enough }).release }
    }
    const release = () => {
      git(['tag', 'v0.0.1'])
      git(['push', '--quiet', 'origin', 'v0.0.1'])
    }
    await body({ dir, work, git, write, commit, first, deploy, records, baseline, gate, release })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
