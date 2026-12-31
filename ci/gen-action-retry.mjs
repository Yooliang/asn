import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'
import { WEB_ALLOWED_ACTIONS } from '../supabase/functions/_shared/web_session.ts'

export const SOURCE_FILE = 'supabase/functions/_shared/action_retry.json'
export const RETRY_FILE = 'app/ui/lib/web/action-retry.mjs'

export const retryText = ({ safe, unless, keyed, must_have: mustHave }, allowed = WEB_ALLOWED_ACTIONS) => [
  'export const RETRY_SAFE_ACTIONS = Object.freeze([',
  ...safe.filter(action => allowed.has(action)).map(action => `  ${JSON.stringify(action)},`),
  '])',
  'export const RETRY_UNLESS = Object.freeze({',
  ...Object.entries(unless).filter(([action]) => allowed.has(action)).map(([action, keys]) => `  ${action}: ${JSON.stringify(keys)},`),
  '})',
  'export const RETRY_KEY_OF = Object.freeze({',
  ...Object.entries(keyed).filter(([action]) => allowed.has(action)).map(([action, key]) => `  ${action}: ${JSON.stringify(key)},`),
  '})',
  'export const MUST_HAVE = Object.freeze({',
  ...Object.entries(mustHave).filter(([action]) => allowed.has(action)).map(([action, need]) => `  ${action}: ${JSON.stringify(need)},`),
  '})',
  '',
].join('\n')

if (isMainScript(import.meta.url)) {
  writeFileDeep(path.join(repoRoot, RETRY_FILE), retryText(JSON.parse(fs.readFileSync(path.join(repoRoot, SOURCE_FILE), 'utf8'))))
  console.log(`已寫入 ${RETRY_FILE}`)
}
