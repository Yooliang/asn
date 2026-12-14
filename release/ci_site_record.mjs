import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'
import { RELAY_URL } from '../site/public/link/config.mjs'
import { checkRecord, VERSION_RE } from './site_record_check.mjs'

const RECORD_TIMEOUT_MS = 30000
const USAGE = '用法：node release/ci_site_record.mjs --version <版本> (--draft <官網紀錄草稿.json> | --linux)'

export function desktopRecord(draft, version) {
  const problems = checkRecord(draft)
  if (problems.length) throw new Error(`官網紀錄草稿不合規則：${problems.map(p => p.message).join('；')}`)
  if (draft.version !== version) throw new Error(`官網紀錄草稿的版本是 ${draft.version}，不是這次的 ${version}`)
  return { version, released_on: draft.date, items: draft.items, platforms: draft.platforms, commit_sha: draft.commit }
}

export const linuxRecord = version => ({ version, platforms: ['Linux'] })

export async function writeRecord(record, { key, fetchImpl = fetch }) {
  const res = await fetchImpl(`${RELAY_URL}?action=site_record_write`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(RECORD_TIMEOUT_MS),
    headers: { 'content-type': 'application/json', 'x-site-record-key': key },
    body: JSON.stringify(record),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`後台拒收：HTTP ${res.status} ${text.slice(0, 300)}`)
  const body = JSON.parse(text)
  if (body?.ok !== true) throw new Error(`後台回應看不懂：${text.slice(0, 300)}`)
  return body
}

export async function main(argv, { env = process.env, readFile = p => fs.readFileSync(p, 'utf8'), fetchImpl = fetch, log = console.log } = {}) {
  const [flag, version, mode, file, ...rest] = argv
  const linux = mode === '--linux' && file === undefined
  const desktop = mode === '--draft' && !!file
  if (flag !== '--version' || !VERSION_RE.test(version ?? '') || !(linux || desktop) || rest.length) { log(USAGE); return 2 }
  const key = env.ASN_SITE_RECORD_KEY
  if (!key) { log('沒有拿到版本紀錄金鑰（environment site-record 的 ASN_SITE_RECORD_KEY）'); return 1 }
  try {
    const record = linux ? linuxRecord(version) : desktopRecord(JSON.parse(readFile(file)), version)
    const r = await writeRecord(record, { key, fetchImpl })
    log(`官網版本紀錄已${r.created ? '新增' : '更新'}：v${version}`)
    return 0
  } catch (e) {
    log(`寫官網版本紀錄失敗：${e.message}`)
    if (linux && e.message.includes('missing_fields')) log('官網還沒有這一版的紀錄：先讓電腦版的 site-record 成功，再按 Re-run failed jobs。')
    return 1
  }
}

if (isMainScript(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
