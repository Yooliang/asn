import fs from 'node:fs'
import path from 'node:path'
import { StepError, bad, trimmed } from './linux_latest_lib.mjs'
import { compareVersions } from './site_files.mjs'

export const SITE_FILES = ['site_official/public/update/latest.json', 'site_official/public/index.html']

const readAt = (git, ref, rel) => { try { return git(['show', `${ref}:${rel}`]) } catch { return null } }
const removeWorktree = (git, wt, log) => { try { git(['worktree', 'remove', '--force', wt]); return true } catch { log(`暫存 worktree 沒清掉：${wt}（可手動 git worktree remove）`); return false } }
const cleanupTmpWorktree = (git, wt, log, added) => {
  if (added && !removeWorktree(git, wt, log)) return
  try { fs.rmSync(wt, { recursive: true, force: true }) } catch (e) { log(`暫存資料夾刪不掉（${wt}）：${e?.message ?? e}`) }
}

export async function pushSiteToMain({ git, fsx, mkTmp, log, version, build, message, runTests, isPublic, maxTries = 3, files = SITE_FILES }) {
  let pub = false
  try { pub = (await isPublic()) === true } catch { pub = false }
  if (!pub) bad(`Release v${version} 還不是公開的（或查不到狀態）：不把版本檔套到主線`)
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    git(['fetch', 'origin', 'main', '--quiet'])
    const base = trimmed(git(['rev-parse', 'origin/main']))
    if (!/^[0-9a-f]{40}$/.test(base)) bad('讀不到最新 origin/main 的 commit')
    const main = {}
    for (const f of files) {
      const t = readAt(git, base, f)
      if (t === null) bad(`最新 origin/main 上讀不到 ${f}`)
      main[f] = t
    }
    let mainVersion
    try { mainVersion = JSON.parse(main[files[0]])?.version } catch { bad('最新 origin/main 上的 latest.json 不是合法的 JSON') }
    if (!/^\d+\.\d+\.\d+$/.test(mainVersion ?? '')) bad('最新 origin/main 上的 latest.json 版本格式不對')
    if (compareVersions(mainVersion, version) > 0) bad(`主線官網的版本是 ${mainVersion}，比這次的 ${version} 新：版號只准往前，不套`)
    const built = build(main)
    const wt = mkTmp()
    let sha = null
    let added = false
    try {
      git(['worktree', 'add', '--detach', wt, base])
      added = true
      for (const f of files) {
        const dest = path.join(wt, ...f.split('/'))
        fsx.mkdirSync(path.dirname(dest), { recursive: true })
        fsx.writeFileSync(dest, built[f])
      }
      git(['-C', wt, 'add', '--', ...files])
      if (git(['-C', wt, 'diff', '--cached', '--name-only']).trim()) {
        const t = await runTests({ cwd: wt })
        if (!t?.ok) bad('提交前的相關測試沒過')
        git(['-C', wt, 'commit', '-m', message, '--', ...files])
        sha = trimmed(git(['-C', wt, 'rev-parse', 'HEAD']))
      }
    } finally {
      cleanupTmpWorktree(git, wt, log, added)
    }
    if (!sha) { log('最新 origin/main 上的兩個網站檔已是這次的內容，不需要提交'); return { sha: base, pushed: false } }
    try { git(['push', 'origin', `${sha}:main`]); return { sha, pushed: true } } catch (e) {
      if (e instanceof StepError) throw e
      log(`推送被拒（第 ${attempt} 次）${attempt < maxTries ? '，重新 fetch 重做' : ''}`)
    }
  }
  bad(`推送回 main 連續被拒 ${maxTries} 次（有人一直在推 main）：請人工處理，不強推`)
}

export const checkoutSiteSha = (git, sha, base = 'origin/main') => { if (base === 'origin/main') git(['checkout', '--detach', sha]) }

export async function withDeploySite({ git, mkTmp, log, repoRoot, base, sha }, run) {
  if (base === 'origin/main') return run(path.join(repoRoot, 'site_official'))
  const wt = mkTmp()
  let added = false
  try {
    git(['worktree', 'add', '--detach', wt, base])
    added = true
    git(['-C', wt, 'restore', `--source=${sha}`, '--staged', '--worktree', '--', 'site_official'])
    return await run(path.join(wt, 'site_official'))
  } finally {
    cleanupTmpWorktree(git, wt, log, added)
  }
}

export const SITE_DEPLOY_WORKFLOW = 'site-deploy.yml'

export const redeployIfSiteMoved = ({ git, gh, repo, sha, log }) => {
  git(['fetch', 'origin', 'main', '--quiet'])
  const moved = git(['diff', '--name-only', sha, 'origin/main', '--', 'site_official/']).trim()
  if (!moved) return false
  log(`部署之後主線的 site_official/ 又有改動（${moved.split('\n').slice(0, 3).join('、')}）：觸發一次 ${SITE_DEPLOY_WORKFLOW} 讓線上追上主線`)
  try { gh(['workflow', 'run', SITE_DEPLOY_WORKFLOW, '--repo', repo, '--ref', 'main']) } catch (e) { bad(`主線的 site_official/ 在部署後又有改動，觸發 ${SITE_DEPLOY_WORKFLOW} 失敗：${String(e?.message ?? e).slice(0, 200)}。請手動到 GitHub Actions 執行它，否則線上會停在舊的內容`) }
  return true
}
