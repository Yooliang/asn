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
  /^docs\//,
  /^\.github\/(?!workflows\/asn-backend-tests\.yml$)/,
  /^ci\/(?!scope\.mjs$|premerge-check\.mjs$)/,
  /^build\/(?!lib\/root\.mjs$)/,
  /^(site_official|site_console|site_demo|site_webapp|site_liff|site_download|release|plugins|deploy|cloudflare|archive|patches|tools)\//,
  /^app\/ui\/(?!lib\/)/,
  /^app\/test\//,
  /^app\/src-tauri\/(?!src\/(bridge\/launcher\.rs|util\/envc\.rs|vendors\/.*)$)/,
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

export const RUST_READS = [
  'docs/design/MAIL-HEADER.md',
  'docs/設定值清單.md',
  'docs/通知種類.md',
  'app/ui/lib/account/claude-accounts.mjs',
  'app/ui/lib/account/context-usage.mjs',
  'app/ui/lib/launch/pi-models.mjs',
  'app/ui/lib/launch/stuck-screens.mjs',
  'app/ui/lib/partner/partner-ops.mjs',
  'app/ui/lib/rooms/collab.mjs',
  'app/ui/pages/askpass/askpass.html',
  'app/ui/pages/askpass/askpass.js',
  'app/ui/pages/list/list.js',
  'app/test/fixtures/partner-op-request.json',
  'app/test/fixtures/whoami.json',
  'app/test/golden/op-note-3163.json',
  'app/test/golden/relay-entry-cases.json',
  'app/test/golden/rust-dead-code-baseline.json',
  'site_official/public/ads.json',
  'site_official/public/update/latest.json',
  'supabase/functions/_shared/account_security_start.json',
  'supabase/functions/_shared/action_retry.json',
  'supabase/functions/_shared/asn_presence.ts',
  'supabase/functions/_shared/card_quota.ts',
  'supabase/functions/_shared/groups.ts',
  'supabase/functions/_shared/login_domains.json',
  'supabase/functions/_shared/login_link_cases.json',
  'supabase/functions/_shared/reserved_sender_cases.json',
  'supabase/functions/_shared/term_view_contract.json',
  'supabase/functions/_shared/visible_name_cases.json',
  'supabase/functions/_shared/waiting_notice.ts',
  'supabase/migrations/20261107110000_term_views.sql',
  'supabase/migrations/20261215080000_perm_req_window_ask.sql',
  'supabase/migrations/20261218010000_patrol_failed_alert.sql',
  'supabase/migrations/20261219040000_waiting_notice_external_imports_title.sql',
]

export const RUST_SKIP = [
  /^(README|AGENTS|CLAUDE|SECURITY|THIRD_PARTY_NOTICES)\.md$|^LICENSE$/,
  /^(docs|site_official|site_console|site_demo|site_webapp|site_liff|site_download|cloudflare|archive)\//,
  /^\.github\/(?!workflows\/asn-linux-build\.yml$)/,
  /^app\/ui\/(lib|pages|parts|shells|themes|img)\//,
  /^app\/test\/(ui|tools|rust|logic|helpers|text-rules|name-key-baseline|smoke|golden|fixtures)\//,
  /^app\/test\/[^/]+-baseline\.json$/,
  /^supabase\/(functions|migrations|rollback|tools)\//,
  /^supabase\/test\/[^/]+\.mjs$/,
]

export const rustScopeOf = files => {
  const list = files.map(f => f.trim()).filter(Boolean)
  if (!list.length) return { rust: true, hits: [] }
  const hits = list.filter(f => RUST_READS.includes(f) || !RUST_SKIP.some(re => re.test(f)))
  return { rust: hits.length > 0, hits }
}

export const SQL_UI_READS = [
  'app/ui/lib/account/account-quota.mjs',
  'app/ui/lib/account/account-roster.mjs',
  'app/ui/lib/account/acct-error.mjs',
  'app/ui/lib/account/add-device.mjs',
  'app/ui/lib/account/browser-credential.mjs',
  'app/ui/lib/account/browser-login.mjs',
  'app/ui/lib/account/claude-accounts.mjs',
  'app/ui/lib/account/cloud-channels.mjs',
  'app/ui/lib/account/cloud-claim.mjs',
  'app/ui/lib/account/cloud-invite.mjs',
  'app/ui/lib/account/context-usage.mjs',
  'app/ui/lib/account/host-approve.mjs',
  'app/ui/lib/account/login.mjs',
  'app/ui/lib/account/minimax-accounts.mjs',
  'app/ui/lib/account/roster-cache.mjs',
  'app/ui/lib/account/switch-result.mjs',
  'app/ui/lib/account/switch-vendors.mjs',
  'app/ui/lib/account/switch-wait.mjs',
  'app/ui/lib/chat/bare-url.mjs',
  'app/ui/lib/chat/chat-note.mjs',
  'app/ui/lib/chat/chat-pins.mjs',
  'app/ui/lib/chat/copy-actions.mjs',
  'app/ui/lib/chat/literal-names.mjs',
  'app/ui/lib/chat/markdown.mjs',
  'app/ui/lib/chat/mention-match.mjs',
  'app/ui/lib/chat/pair-transport.mjs',
  'app/ui/lib/chat/reply-quote.mjs',
  'app/ui/lib/chat/text.mjs',
  'app/ui/lib/core/client-id.mjs',
  'app/ui/lib/core/dialog.mjs',
  'app/ui/lib/core/event-hub.mjs',
  'app/ui/lib/core/flags.mjs',
  'app/ui/lib/core/freshness.mjs',
  'app/ui/lib/core/host.mjs',
  'app/ui/lib/core/latest-call.mjs',
  'app/ui/lib/core/merge-sync.mjs',
  'app/ui/lib/core/paced-query.mjs',
  'app/ui/lib/core/parse-url.mjs',
  'app/ui/lib/core/report-bus.mjs',
  'app/ui/lib/core/report-reload.mjs',
  'app/ui/lib/core/rust-bridge.mjs',
  'app/ui/lib/core/rust-events.mjs',
  'app/ui/lib/core/sheet-drag.mjs',
  'app/ui/lib/core/subscribers.mjs',
  'app/ui/lib/core/swipe-pager.mjs',
  'app/ui/lib/core/sync-loop.mjs',
  'app/ui/lib/core/tauri.mjs',
  'app/ui/lib/core/ui-kit.mjs',
  'app/ui/lib/core/value.mjs',
  'app/ui/lib/device/device-identity.mjs',
  'app/ui/lib/device/device-known.mjs',
  'app/ui/lib/device/device-order.mjs',
  'app/ui/lib/device/device-state.mjs',
  'app/ui/lib/device/known-peers.mjs',
  'app/ui/lib/device/node-platform.mjs',
  'app/ui/lib/device/presence.mjs',
  'app/ui/lib/device/web-idle-text.mjs',
  'app/ui/lib/i18n/catalog.mjs',
  'app/ui/lib/i18n/lang.mjs',
  'app/ui/lib/i18n/t.mjs',
  'app/ui/lib/launch/auto-resume.mjs',
  'app/ui/lib/launch/model-catalog.mjs',
  'app/ui/lib/launch/model-id.mjs',
  'app/ui/lib/launch/pi-models.mjs',
  'app/ui/lib/launch/remote-models.mjs',
  'app/ui/lib/launch/stuck-screens.mjs',
  'app/ui/lib/link/inbox-ledger.mjs',
  'app/ui/lib/link/ledger-gate.mjs',
  'app/ui/lib/link/ledger-memory.mjs',
  'app/ui/lib/link/ledger-talks.mjs',
  'app/ui/lib/link/link-core.mjs',
  'app/ui/lib/link/link-line.mjs',
  'app/ui/lib/link/room-cursor.mjs',
  'app/ui/lib/mobile/mobile-device-login.mjs',
  'app/ui/lib/mobile/mobile-launch.mjs',
  'app/ui/lib/mobile/mobile-setup.mjs',
  'app/ui/lib/notice/ask-box.mjs',
  'app/ui/lib/notice/ask-sheets.mjs',
  'app/ui/lib/notice/banner-host.mjs',
  'app/ui/lib/notice/held.mjs',
  'app/ui/lib/notice/login-code-ask.mjs',
  'app/ui/lib/notice/message-remote.mjs',
  'app/ui/lib/notice/message-table.mjs',
  'app/ui/lib/notice/notice-d-store.mjs',
  'app/ui/lib/notice/notice-read.mjs',
  'app/ui/lib/notice/notice.mjs',
  'app/ui/lib/notice/notify-sinks.mjs',
  'app/ui/lib/notice/notify.mjs',
  'app/ui/lib/notice/perm-ask.mjs',
  'app/ui/lib/notice/plain-errors.mjs',
  'app/ui/lib/notice/secret-ask.mjs',
  'app/ui/lib/notice/suspended.mjs',
  'app/ui/lib/notice/sys-alert-bar.mjs',
  'app/ui/lib/partner-id.mjs',
  'app/ui/lib/partner/ask-choice.mjs',
  'app/ui/lib/partner/awaiting.mjs',
  'app/ui/lib/partner/partner-launch-ui.mjs',
  'app/ui/lib/partner/partner-line.mjs',
  'app/ui/lib/partner/partner-name.mjs',
  'app/ui/lib/partner/partner-state.mjs',
  'app/ui/lib/partner/partner-status.mjs',
  'app/ui/lib/partner/partner-sync-bar.mjs',
  'app/ui/lib/partner/partner-vendor.mjs',
  'app/ui/lib/partner/poll-trouble.mjs',
  'app/ui/lib/partner/routing.mjs',
  'app/ui/lib/photo/attach-time.mjs',
  'app/ui/lib/photo/doc-preview.mjs',
  'app/ui/lib/photo/photo-inline.mjs',
  'app/ui/lib/photo/photo.mjs',
  'app/ui/lib/rooms/card-limit.mjs',
  'app/ui/lib/rooms/card-submit.mjs',
  'app/ui/lib/rooms/collab.mjs',
  'app/ui/lib/rooms/groups.mjs',
  'app/ui/lib/roster/projects-sync.mjs',
  'app/ui/lib/roster/projects.mjs',
  'app/ui/lib/roster/roster-fail-bar.mjs',
  'app/ui/lib/roster/roster.mjs',
  'app/ui/lib/roster/start-time.mjs',
  'app/ui/lib/roster/twin-device.mjs',
  'app/ui/lib/settings/local-prefs.mjs',
  'app/ui/lib/settings/save-health.mjs',
  'app/ui/lib/settings/security.mjs',
  'app/ui/lib/settings/settings-changed.mjs',
  'app/ui/lib/settings/settings-load.mjs',
  'app/ui/lib/settings/settings-save.mjs',
  'app/ui/lib/settings/web-lock.mjs',
  'app/ui/lib/status/bar-status.mjs',
  'app/ui/lib/term/term-ask.mjs',
  'app/ui/lib/term/term-keys.mjs',
  'app/ui/lib/term/term-width.mjs',
  'app/ui/lib/update/releases.mjs',
  'app/ui/lib/update/remote-update.mjs',
  'app/ui/lib/update/update.mjs',
  'app/ui/lib/web/action-retry.mjs',
  'app/ui/lib/web/timeout-signal.mjs',
  'app/ui/lib/web/web-attach.mjs',
  'app/ui/lib/web/web-backend.mjs',
  'app/ui/lib/web/web-bell.mjs',
  'app/ui/lib/web/web-errors.mjs',
  'app/ui/lib/web/web-idle-watch.mjs',
  'app/ui/lib/web/web-login.mjs',
  'app/ui/lib/web/web-pin.mjs',
  'app/ui/lib/web/web-presence.mjs',
  'app/ui/lib/web/web-requests.mjs',
  'app/ui/lib/web/web-session.mjs',
  'app/ui/lib/web/web-uplink.mjs',
]

export const SQL_READS = [
  /^app\/test\/(helpers\/(tmp-dir|name-key-strip|mail-tips)\.mjs|golden\/op-note-3163\.json)$/,
  /^docs\/(通知種類|design\/USAGE-VENDORS)\.md$/,
  /^cloudflare\/relay-proxy\/worker\.js$/,
  /^release\/(asn_cli|github_release|migration_risk|site_record_platforms|tmp_dir)\.mjs$/,
  /^build\/lib\/root\.mjs$/,
  /^ci\/(run-root-tests\.mjs|retry-external\.sh)$/,
  /^app\/src-tauri\/src\/(inbox_mode|secret_remote\/link|agent_setup\/device_login|vendors\/claude\/claude_login_flow|vendors\/codex\/codex_device_login|device\/device_relay)\.rs$/,
  /^\.github\/workflows\/asn-linux-build\.yml$/,
]

export const SQL_SKIP = [
  /^app\/(ui\/(lib|pages|parts|shells|themes|img)\/|test\/|src-tauri\/|package(-lock)?\.json$)/,
  /^(docs|site_official|site_console|site_demo|site_webapp|site_liff|site_download|plugins|deploy|cloudflare|archive|patches|tools|release|build|ci|\.github)\//,
  /^(README|AGENTS|CLAUDE|SECURITY|THIRD_PARTY_NOTICES)\.md$|^LICENSE$/,
]

export const sqlScopeOf = files => {
  const list = files.map(f => f.trim()).filter(Boolean)
  if (!list.length) return { sql: true, hits: [] }
  const hits = list.filter(f => SQL_UI_READS.includes(f) || SQL_READS.some(re => re.test(f)) || !SQL_SKIP.some(re => re.test(f)))
  return { sql: hits.length > 0, hits }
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
  'liff-deploy.yml': ['.github/workflows/liff-deploy.yml', 'site_liff/**', 'site_webapp/deploy.mjs', 'release/FIREBASE_TOOLS_VERSION', 'release/online_checks.mjs'],
}

export const pushScope = (yaml, files, name = '') => {
  const list = files.map(f => f.trim()).filter(Boolean)
  const paths = parseTriggerPaths(yaml, 'push').paths ?? PR_PATHS_WITHOUT_PUSH[name]
  if (!list.length || !paths) return { run: true, hits: [] }
  const hits = list.filter(f => pathsMatch(paths, f))
  return { run: hits.length > 0, hits }
}

export const LINUX_WIN_SKIP = /^app\/src-tauri\/gen\/android\//
export const LINUX_WIN = /^(app\/src-tauri\/|build\/|ci\/retry-external\.sh$|ci\/rust-dead-code\.mjs$|app\/test\/golden\/rust-dead-code-baseline-windows\.json$|\.github\/workflows\/asn-linux-build\.yml$)/
export const LINUX_ANDROID = /^(app\/src-tauri\/gen\/android\/|app\/src-tauri\/(Cargo\.toml|Cargo\.lock|build\.rs|tauri[^/]*\.json)$|\.github\/workflows\/asn-linux-build\.yml$)/
export const LINUX_SMOKE = /^(app\/ui\/|app\/test\/(smoke\/|fake-relay\.mjs$|helpers\/tmp-dir\.mjs$|fixtures\/pi-list-models-30home\.txt$)|app\/src-tauri\/(src\/lib\.rs$|tests\/fixtures\/(agy|codex)-models\/)|app\/package\.json$|app\/package-lock\.json$|build\/|release\/prep\.mjs$|shared\/backend-config\.mjs$|\.github\/workflows\/asn-linux-build\.yml$)/
export const LINUX_SQL_WITHOUT_CORE = /^(docs\/(通知種類|design\/USAGE-VENDORS)\.md$|supabase\/)/

export const linuxBuildScope = (yaml, files, headRef = '') => {
  const list = files.filter(Boolean)
  if (!list.length) return { core: true, rust: true, windows: true, android: true, smoke: true, sql: true, hits: [] }
  const push = pushScope(yaml, list, 'asn-linux-build.yml')
  const sql = sqlScopeOf(list)
  if (!push.run) return { core: false, rust: false, windows: false, android: false, smoke: false, sql: sql.sql && list.some(f => LINUX_SQL_WITHOUT_CORE.test(f)), hits: sql.hits }
  const rust = rustScopeOf(list)
  return {
    core: true,
    rust: headRef.startsWith('pack/') || rust.rust,
    windows: list.some(f => !LINUX_WIN_SKIP.test(f) && LINUX_WIN.test(f)),
    android: list.some(f => LINUX_ANDROID.test(f)),
    smoke: list.some(f => LINUX_SMOKE.test(f)),
    sql: sql.sql,
    hits: [...new Set([...push.hits, ...rust.hits, ...sql.hits])],
  }
}

export const linuxBuildLine = ({ core, rust, windows, android, smoke, sql }) => `core=${core} rust=${rust} windows=${windows} android=${android} smoke=${smoke} sql=${sql}`

const workflowArg = process.argv.indexOf('--workflow')
const linuxArg = process.argv.indexOf('--linux-build')

if (isMainScript(import.meta.url) && workflowArg > 0) {
  const file = process.argv[workflowArg + 1]
  const { run, hits } = pushScope(fs.readFileSync(file, 'utf8'), fs.readFileSync(0, 'utf8').split('\n'), file.split('/').pop())
  for (const f of hits) console.error(`命中這支要跑的路徑：${f}`)
  console.log(`run=${run}`)
} else if (isMainScript(import.meta.url) && linuxArg > 0) {
  const got = linuxBuildScope(fs.readFileSync(process.argv[linuxArg + 1], 'utf8'), fs.readFileSync(0, 'utf8').split('\n'), process.env.HEAD_REF)
  for (const f of got.hits) console.error(`命中這支要看的路徑：${f}`)
  console.log(linuxBuildLine(got))
} else if (isMainScript(import.meta.url) && process.argv.includes('--edge')) {
  const { edge, hits } = edgeScopeOf(fs.readFileSync(0, 'utf8').split('\n'))
  for (const f of hits) console.error(`命中後端函式檢查範圍：${f}`)
  console.log(`edge=${edge}`)
} else if (isMainScript(import.meta.url) && process.argv.includes('--rust')) {
  const { rust, hits } = rustScopeOf(fs.readFileSync(0, 'utf8').split('\n'))
  for (const f of hits) console.error(`命中 Rust 檢查範圍：${f}`)
  console.log(`rust=${rust}`)
} else if (isMainScript(import.meta.url) && process.argv.includes('--sql')) {
  const { sql, hits } = sqlScopeOf(fs.readFileSync(0, 'utf8').split('\n'))
  for (const f of hits) console.error(`命中 SQL 測試範圍：${f}`)
  console.log(`sql=${sql}`)
} else if (isMainScript(import.meta.url)) {
  const { shots, effects, preview, hits } = scopeOf(fs.readFileSync(0, 'utf8').split('\n'))
  for (const [f, k] of hits) console.error(`命中畫面比對範圍：${f}（${k}）`)
  console.log(`shots=${shots}`)
  console.log(`effects=${effects}`)
  console.log(`preview=${preview}`)
}
