import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { repoRoot } from '../../../build/lib/root.mjs'

export const IDENT = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.autocrlf=false']
export const FIXTURE_COMMIT_DATE = '2026-12-01T00:00:00Z'
export const gitIn = cwd => args => execFileSync('git', [...IDENT, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_COMMITTER_DATE: FIXTURE_COMMIT_DATE } })
export const json = version => `{\n  "name": "asn",\n  "version": "${version}"\n}\n`
export const versionFiles = version => ({
  'app/package.json': json(version),
  'app/src-tauri/tauri.conf.json': json(version),
  'app/src-tauri/Cargo.toml': `[package]\nname = "asn"\nversion = "${version}"\n`,
  'app/src-tauri/Cargo.lock': `[[package]]\nname = "asn"\nversion = "${version}"\n`,
  'plugins/claude-mod/.claude-plugin/plugin.json': json(version),
})

const templates = new Map()
process.on('exit', () => { for (const t of templates.values()) fs.rmSync(t.dir, { recursive: true, force: true }) })

export function copyOfTemplate(key, prefix, build) {
  let tpl = templates.get(key)
  if (!tpl) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}tpl-`))
    tpl = { dir, info: build(dir) }
    for (const sub of ['origin.git', 'work']) {
      const cwd = path.join(dir, sub)
      gitIn(cwd)(['gc', '--quiet', '--prune=now'])
      fs.rmSync(path.join(cwd, sub === 'work' ? '.git' : '', 'hooks'), { recursive: true, force: true })
    }
    templates.set(key, tpl)
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.cpSync(tpl.dir, dir, { recursive: true })
  const work = gitIn(path.join(dir, 'work'))
  const origin = path.join(dir, 'origin.git')
  work(['remote', 'set-url', 'origin', origin])
  const url = work(['remote', 'get-url', 'origin']).trim()
  if (path.resolve(url) !== path.resolve(origin)) throw new Error(`複製出來的倉庫原端網址沒改到新資料夾：${url}，應是 ${origin}`)
  return { dir, info: tpl.info }
}

function buildRepo(dir, { baseFiles, fileVersion, changelogTop, packs, tags }) {
  gitIn(dir)(['init', '--quiet', '--bare', '--initial-branch=main', 'origin.git'])
  gitIn(dir)(['clone', '--quiet', 'origin.git', 'work'])
  const work = path.join(dir, 'work')
  const git = gitIn(work)
  const commit = (files, message) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true })
      fs.writeFileSync(path.join(work, file), text)
    }
    git(['add', '.'])
    git(['commit', '--quiet', '-m', message])
  }
  git(['checkout', '--quiet', '-B', 'main'])
  const real = file => fs.readFileSync(path.join(repoRoot, file), 'utf8').replace(/\r\n/g, '\n')
  commit({
    ...versionFiles(fileVersion),
    'app/CHANGELOG.md': `# 版本記錄\n\n## ${changelogTop}（2026-12-15）\n- 改善：舊的一條\n`,
    'build/lib/root.mjs': real('build/lib/root.mjs'),
    ...baseFiles,
  }, 'base')
  git(['tag', 'v0.3.29'])
  for (const t of tags) git(['tag', t])
  const merges = []
  for (let i = 1; i <= packs; i++) {
    git(['checkout', '--quiet', '-b', `pack-${i}`, 'main'])
    git(['checkout', '--quiet', '-b', `member-${i}`])
    commit({ [`app/ui/f${i}.mjs`]: `export const n = ${i}\n` }, `work ${i}`)
    git(['checkout', '--quiet', `pack-${i}`])
    git(['merge', '--quiet', '--no-ff', `member-${i}`, '-m', `Merge pull request #10${i}: 修第 ${i} 個毛病（#900${i}）`])
    git(['checkout', '--quiet', 'main'])
    git(['merge', '--quiet', '--no-ff', `pack-${i}`, '-m', `Merge pull request #20${i} from Yooliang/pack/auto-${i}`, '-m', `合併包 auto-${i}： #10${i}`])
    merges.push(git(['rev-parse', 'HEAD']).trim())
  }
  git(['push', '--quiet', 'origin', 'main', 'v0.3.29', ...tags])
  git(['checkout', '--quiet', '--detach', 'v0.3.29'])
  return { merges }
}

export function withRepo({ baseFiles = {}, fileVersion = '0.3.29', changelogTop = '0.3.29', packs = 6, tags = [] } = {}, body) {
  const opts = { baseFiles, fileVersion, changelogTop, packs, tags }
  const { dir, info } = copyOfTemplate(JSON.stringify(opts), 'release-line-4661-', d => buildRepo(d, opts))
  const drop = () => fs.rmSync(dir, { recursive: true, force: true })
  let result
  try {
    const work = path.join(dir, 'work')
    result = body({ dir, work, git: gitIn(work), merges: info.merges })
  } catch (e) {
    drop()
    throw e
  }
  if (typeof result?.then === 'function') return result.finally(drop)
  drop()
  return result
}

const GH_DEFAULT_LIMIT = 30
export const listedByGh = (args, all) => all.slice(0, args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : GH_DEFAULT_LIMIT)
export const behindOthers = (own, others = 137) => [...Array.from({ length: others }, (_, i) => ({ number: i + 1, headRefName: `work/x-${i}`, isCrossRepository: false, title: '' })), ...own]
