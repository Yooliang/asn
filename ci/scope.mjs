import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'
import { parseTriggerPaths, pathsMatch } from './premerge-check.mjs'

export const SHOTS_RULES = [
  [/^\.github\/pull_request_template\.md$/, 'none'],
  [/^site_demo\//, 'none'],
  [/^site_webapp\//, 'none'],
  [/^site_liff\//, 'none'],
  [/^\.github\//, 'all'],
  [/^ci\//, 'all'],
  [/^app\/test\/smoke\//, 'all'],
  [/^app\/ui\/img\//, 'shots'],
  [/^(shared|app\/ui)\//, 'all'],
  [/^app\/test\/golden\/settings-effects\.json$/, 'effects'],
  [/^app\/test\/golden\/(hit-targets-baseline\.json$|shots-intended\/)/, 'shots'],
  [/^app\/test\/golden\//, 'none'],
  [/^app\/test\/tools\/hit-targets\.test\.mjs$/, 'shots'],
  [/^app\/test\/helpers\/tmp-dir\.mjs$/, 'all'],
  [/^app\/test\/(ui|tools|rust|logic|helpers|text-rules|name-key-baseline)\//, 'none'],
  [/^app\/test\/[^/]+-baseline\.json$/, 'none'],
  [/^app\/src-tauri\/(src\/lib\.rs$|tests\/fixtures\/(agy-models|codex-models)\/)/, 'all'],
  [/^app\/src-tauri\//, 'none'],
  [/^app\/(package\.json|package-lock\.json)$/, 'all'],
  [/^release\/prep\.mjs$/, 'all'],
  [/^release\//, 'none'],
  [/^build\/(lib\/|dicebear-entry\.mjs$)/, 'all'],
  [/^build\//, 'none'],
  [/^(supabase|docs|site_official|site_console|deploy|plugins|cloudflare|patches|archive)\//, 'none'],
  [/^(README|AGENTS|CLAUDE|SECURITY|THIRD_PARTY_NOTICES)\.md$|^LICENSE$/, 'none'],
]

export const PREVIEW_RE = /^(site_demo\/|site_webapp\/|app\/ui\/|app\/test\/smoke\/|app\/test\/fake-relay\.mjs$|app\/package(-lock)?\.json$|app\/CHANGELOG\.md$|release\/prep\.mjs$|build\/lib\/|build\/dicebear-entry\.mjs$|app\/src-tauri\/tests\/|shared\/backend-config\.mjs$|\.github\/workflows\/asn-ui-shots\.yml$|ci\/scope\.mjs$)/

export const kindOf = file => {
  for (const [re, kind] of SHOTS_RULES) if (re.test(file)) return kind
  return 'all'
}

export const scopeOf = files => {
  const list = files.map(f => f.trim()).filter(Boolean)
  if (!list.length) return { shots: true, effects: true, preview: true, hits: [] }
  const kinds = list.map(f => [f, kindOf(f)])
  return {
    shots: kinds.some(([, k]) => k === 'all' || k === 'shots'),
    effects: kinds.some(([, k]) => k === 'all' || k === 'effects'),
    preview: list.some(f => PREVIEW_RE.test(f)),
    hits: kinds.filter(([, k]) => k !== 'none'),
  }
}

export const EDGE_SKIP = [
  /^(README|AGENTS|CLAUDE|SECURITY|THIRD_PARTY_NOTICES)\.md$|^LICENSE$/,
  /^docs\/(?!AUTH\.md$)/,
  /^\.github\/(?!workflows\/asn-backend-tests\.yml$)/,
  /^ci\/(?!scope\.mjs$|premerge-check\.mjs$)/,
  /^build\/(?!lib\/root\.mjs$)/,
  /^(site_official|site_console|site_demo|site_webapp|site_liff|site_download|release|plugins|deploy|cloudflare|archive|patches|tools)\//,
  /^app\/ui\/(?!lib\/)/,
  /^app\/test\//,
  /^app\/src-tauri\/(?!src\/(bridge\/launcher\.rs|util\/envc\.rs)$)/,
  /^app\/(package\.json|package-lock\.json)$/,
  /^supabase\/(test|tools|gen-sql|migrate|oneoff|provision)\//,
  /^supabase\/config\.toml$/,
]

export const edgeScopeOf = files => {
  const list = files.map(f => f.trim()).filter(Boolean)
  if (!list.length) return { edge: true, hits: [] }
  const hits = list.filter(f => !EDGE_SKIP.some(re => re.test(f)))
  return { edge: hits.length > 0, hits }
}

export const DEMO_DEPLOY_RE = /^(\.github\/workflows\/demo-deploy\.yml$|ci\/demo_deploy\.mjs$|release\/FIREBASE_TOOLS_VERSION$|release\/online_checks\.mjs$)/

export const demoScopeOf = files => {
  const list = files.map(f => f.trim()).filter(Boolean)
  const hits = list.filter(f => PREVIEW_RE.test(f) || DEMO_DEPLOY_RE.test(f))
  return { deploy: hits.length > 0, hits }
}

export const PR_PATHS_WITHOUT_PUSH = {
  'wezterm-build.yml': ['.github/workflows/wezterm-build.yml', 'build/wezterm/wezterm-*.sh', 'build/wezterm/wezterm-*.mjs', 'patches/wezterm/**'],
  'webapp-deploy.yml': ['.github/workflows/webapp-deploy.yml', 'site_webapp/**', 'release/FIREBASE_TOOLS_VERSION', 'release/online_checks.mjs'],
}

export const pushScope = (yaml, files, name = '') => {
  const list = files.map(f => f.trim()).filter(Boolean)
  const paths = parseTriggerPaths(yaml, 'push').paths ?? PR_PATHS_WITHOUT_PUSH[name]
  if (!list.length || !paths) return { run: true, hits: [] }
  const hits = list.filter(f => pathsMatch(paths, f))
  return { run: hits.length > 0, hits }
}

const workflowArg = process.argv.indexOf('--workflow')

if (isMainScript(import.meta.url) && workflowArg > 0) {
  const file = process.argv[workflowArg + 1]
  const { run, hits } = pushScope(fs.readFileSync(file, 'utf8'), fs.readFileSync(0, 'utf8').split('\n'), file.split('/').pop())
  for (const f of hits) console.error(`命中這支要跑的路徑：${f}`)
  console.log(`run=${run}`)
} else if (isMainScript(import.meta.url) && process.argv.includes('--edge')) {
  const { edge, hits } = edgeScopeOf(fs.readFileSync(0, 'utf8').split('\n'))
  for (const f of hits) console.error(`命中後端函式檢查範圍：${f}`)
  console.log(`edge=${edge}`)
} else if (isMainScript(import.meta.url)) {
  const { shots, effects, preview, hits } = scopeOf(fs.readFileSync(0, 'utf8').split('\n'))
  for (const [f, k] of hits) console.error(`命中畫面比對範圍：${f}（${k}）`)
  console.log(`shots=${shots}`)
  console.log(`effects=${effects}`)
  console.log(`preview=${preview}`)
}
