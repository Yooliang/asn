import fs from 'node:fs'
import { isMainScript } from '../build/lib/root.mjs'
import { RELAY_URL } from '../shared/backend-config.mjs'
import { checkRecord, VERSION_RE } from './site_record_check.mjs'

const RECORD_TIMEOUT_MS = 30000
export const RETRY_INTERVAL_MS = 60000
export const RETRY_LIMIT = 15
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const USAGE = '用法：node release/ci_site_record.mjs --version <版本> (--draft <官網紀錄草稿.json> | --linux)'

export function desktopRecord(draft, version) {
  const problems = checkRecord(draft)
  if (problems.length) throw new Error(`官網紀錄草稿不合規則：${problems.map(p => p.message).join('；')}`)
  if (draft.version !== version) throw new Error(`官網紀錄草稿的版本是 ${draft.version}，不是這次的 ${version}`)
  return { version, released_on: draft.date, items: draft.items, platforms: draft.platforms, commit_sha: draft.commit }
}

export const linuxRecord = version => ({ version, platforms: ['Linux'] })

export function recordBase(raw) {
  if (raw === undefined || raw.trim() === '') return RELAY_URL
  const url = raw.trim()
  if (!/^https:\/\/[^\s?#]+$/.test(url)) throw new Error('ASN_SITE_RECORD_URL 格式不對：必須以 https:// 開頭，不能含空白、? 或 #')
  return url
}

export async function writeRecord(record, { key, fetchImpl = fetch, base = RELAY_URL }) {
  const res = await fetchImpl(`${base}?action=site_record_write`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(RECORD_TIMEOUT_MS),
    headers: { 'content-type': 'application/json', 'x-site-record-key': key },
    body: JSON.stringify(record),
  })
  const text = await res.text()
  if (!res.ok) {
    const error = new Error(`後台拒收：HTTP ${res.status} ${text.slice(0, 300)}`)
    error.recordMissing = res.status === 400 && /"error"\s*:\s*"missing_fields"/.test(text)
    throw error
  }
  const body = JSON.parse(text)
  if (body?.ok !== true) throw new Error(`後台回應看不懂：${text.slice(0, 300)}`)
  return body
}

async function writeOnceRecordExists(record, options, { sleep, log }) {
  for (let retry = 1; ; retry++) {
    try {
      return await writeRecord(record, options)
    } catch (e) {
      if (!e.recordMissing || retry > RETRY_LIMIT) throw e
      log(`電腦版那一版的紀錄還沒寫好，${RETRY_INTERVAL_MS / 1000} 秒後再試（第 ${retry}／${RETRY_LIMIT} 次）`)
      await sleep(RETRY_INTERVAL_MS)
    }
  }
}

export async function main(argv, { env = process.env, readFile = p => fs.readFileSync(p, 'utf8'), fetchImpl = fetch, log = console.log, sleep = wait } = {}) {
  const [flag, version, mode, file, ...rest] = argv
  const linux = mode === '--linux' && file === undefined
  const desktop = mode === '--draft' && !!file
  if (flag !== '--version' || !VERSION_RE.test(version ?? '') || !(linux || desktop) || rest.length) { log(USAGE); return 2 }
  const key = env.ASN_SITE_RECORD_KEY
  if (!key) { log('沒有拿到版本紀錄金鑰（environment site-record 的 ASN_SITE_RECORD_KEY）'); return 1 }
  try {
    const base = recordBase(env.ASN_SITE_RECORD_URL)
    const record = linux ? linuxRecord(version) : desktopRecord(JSON.parse(readFile(file)), version)
    const options = { key, fetchImpl, base }
    const r = linux ? await writeOnceRecordExists(record, options, { sleep, log }) : await writeRecord(record, options)
    log(`官網版本紀錄已${r.created ? '新增' : '更新'}：v${version}`)
    return 0
  } catch (e) {
    log(`寫官網版本紀錄失敗：${e.message}`)
    if (linux && e.recordMissing) log('等不到電腦版那一版的紀錄：先讓電腦版的 site-record 成功，再按 Re-run failed jobs。')
    return 1
  }
}

if (isMainScript(import.meta.url)) process.exitCode = await main(process.argv.slice(2))
