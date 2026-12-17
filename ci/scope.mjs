import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'
import { parseTriggerPaths, pathsMatch } from './premerge-check.mjs'

export const SHOTS_RULES = [
  [/^\.github\/pull_request_template\.md$/, 'none'],
  [/^site_demo\//, 'none'],
  [/^\.github\//, 'all'],
  [/^ci\//, 'all'],
  [/^app\/test\/smoke\//, 'all'],
  [/^app\/ui\/img\//, 'shots'],
  [/^(shared|app\/ui)\//, 'all'],
  [/^app\/test\/golden\/settings-effects\.json$/, 'effects'],
  [/^app\/test\/golden\/(hit-targets-baseline\.json$|shots-intended\/)/, 'shots'],
  [/^app\/test\/golden\//, 'none'],
  [/^app\/test\/tools\/hit-targets\.test\.mjs$/, 'shots'],
  [/^app\/test\/(ui|tools|rust|logic|helpers|text-rules|name-key-baseline)\//, 'none'],
  [/^app\/test\/[^/]+-baseline\.json$/, 'none'],
  [/^app\/src-tauri\/(src\/lib\.rs$|tests\/fixtures\/(agy-models|codex-models)\/)/, 'all'],
  [/^app\/src-tauri\//, 'none'],
  [/^app\/(package\.json|package-lock\.json)$/, 'all'],
  [/^release\/prep\.mjs$/, 'all'],
  [/^release\//, 'none'],
  [/^build\/(lib\/|dicebear-entry\.mjs$)/, 'all'],
  [/^build\//, 'none'],
  [/^site_official\/public\/link\/config\.mjs$/, 'all'],
  [/^(supabase|docs|site_official|site_console|deploy|plugins|cloudflare|patches|archive)\//, 'none'],
  [/^(README|AGENTS|CLAUDE|SECURITY|THIRD_PARTY_NOTICES)\.md$|^LICENSE$/, 'none'],
]

export const PREVIEW_RE = /^(site_demo\/|app\/ui\/|app\/test\/smoke\/|app\/test\/fake-relay\.mjs$|app\/package(-lock)?\.json$|release\/prep\.mjs$|build\/lib\/|build\/dicebear-entry\.mjs$|app\/src-tauri\/tests\/|site_official\/public\/link\/config\.mjs$|\.github\/workflows\/asn-ui-shots\.yml$|ci\/scope\.mjs$)/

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

export const pushScope = (yaml, files) => {
  const list = files.map(f => f.trim()).filter(Boolean)
  const { paths } = parseTriggerPaths(yaml, 'push')
  if (!list.length || !paths) return { run: true, hits: [] }
  const hits = list.filter(f => pathsMatch(paths, f))
  return { run: hits.length > 0, hits }
}

const workflowArg = process.argv.indexOf('--workflow')

if (isMainScript(import.meta.url) && workflowArg > 0) {
  const { run, hits } = pushScope(fs.readFileSync(process.argv[workflowArg + 1], 'utf8'), fs.readFileSync(0, 'utf8').split('\n'))
  for (const f of hits) console.error(`命中推主線的路徑：${f}`)
  console.log(`run=${run}`)
} else if (isMainScript(import.meta.url)) {
  const { shots, effects, preview, hits } = scopeOf(fs.readFileSync(0, 'utf8').split('\n'))
  for (const [f, k] of hits) console.error(`命中畫面比對範圍：${f}（${k}）`)
  console.log(`shots=${shots}`)
  console.log(`effects=${effects}`)
  console.log(`preview=${preview}`)
}
