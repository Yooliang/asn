import fs from 'node:fs'
import path from 'node:path'
import { PAUSED_TEXT, accountPaused, cfg, env, ensureDir, writeAtomic, hasKey, keyByPlatform, keyHeader, migrateRelayUrl, LEGACY_RELAY_URL, NEW_RELAY_URL } from './lib.mjs'

const SITE_CONFIG = 'https://relay.myasn.app/link/config.mjs'
const args = process.argv.slice(2)
const flag = n => args.includes(n)
const opt = n => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const bye = (code, msg) => { if (msg) console.error(msg); process.exit(code) }
const cleanName = v => { const s = String(v ?? '').replace(/,/g, '，').trim(); return s && [...s].length <= 40 && !/[\u0000-\u001f\u007f-\u009f]/.test(s) ? s : '' }
const cleanMail = v => { const s = String(v ?? '').trim().toLowerCase(); return /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(s) ? s : '' }
const VENDORS = ['claude', 'codex', 'gemini', 'grok', 'muse']

function readEnvFile() {
  const out = {}
  try {
    for (const line of fs.readFileSync(cfg.envFile, 'utf8').split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line)
      if (m) out[m[1]] = m[2].trim().replace(/^'(.*)'$/, '$1').replace(/'\\''/g, "'")
    }
  } catch {}
  return out
}
const homePair = env('CLOUD_HOME') ? { ASN_CLOUD_HOME: path.resolve(cfg.home) } : {}
const quote = v => "'" + String(v).replace(/'/g, "'\\''") + "'"
function setEnvFile(pairs) {
  let lines = []
  try { lines = fs.readFileSync(cfg.envFile, 'utf8').split('\n').filter(l => l !== '') } catch {}
  for (const [k, v] of Object.entries(pairs)) {
    const at = lines.findIndex(l => new RegExp(`^\\s*(export\\s+)?${k}=`).test(l))
    if (v === null) { if (at >= 0) lines.splice(at, 1); continue }
    const line = `${k}=${quote(v)}`
    if (at >= 0) lines[at] = line; else lines.push(line)
  }
  writeAtomic(cfg.envFile, lines.join('\n') + '\n')
}

async function relayUrl() {
  const fileUrl = readEnvFile().ASN_RELAY_URL || ''
  if (migrateRelayUrl(fileUrl) !== fileUrl.trim().replace(/\/+$/, '')) {
    setEnvFile({ ASN_RELAY_URL: NEW_RELAY_URL })
    console.error(`relay.env 存的是舊預設後台網址 ${LEGACY_RELAY_URL}，已改寫成 ${NEW_RELAY_URL}；自訂網址不受影響`)
  }
  const given = env('RELAY_URL') || fileUrl
  if (given) return migrateRelayUrl(given)
  let res
  try { res = await fetch(SITE_CONFIG, { signal: AbortSignal.timeout(20_000) }) } catch (e) { bye(2, `連不到後端主機 relay.myasn.app（${e.message}）：先照第 1 節「連不到 ASN 時」請人放行 relay.myasn.app；走代理的環境另外確認 NODE_USE_ENV_PROXY=1 與 NODE_EXTRA_CA_CERTS（見第 1 節）。也可以請人直接告訴你 ASN 後端網址，寫進 relay.env 的 ASN_RELAY_URL`) }
  const m = res.ok ? /export const RELAY_URL = "(https:\/\/[A-Za-z0-9.-]+(?:\/functions\/v1\/relay)?)"/.exec(await res.text()) : null
  if (!m) bye(2, '讀不到 ASN 的公開設定（relay.myasn.app）的後端網址；請人告訴你 ASN 後端網址，寫進 relay.env 的 ASN_RELAY_URL')
  setEnvFile({ ASN_RELAY_URL: m[1] })
  return m[1]
}

const hostOf = u => { try { return new URL(u).host } catch { return u } }
const NEXT_STEP = '還沒完成：接著照第 4 節建立收信、寄信與名單回報（登記夥伴編號、roster），跑第 8 節驗收；只看到 JOINED 不算加入完成，名單上還不會有你'
async function call(base, action, body, auth = {}) {
  let res
  try { res = await fetch(`${base}?action=${action}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...auth }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000) }) } catch (e) { throw new Error(`連不到後端主機 ${hostOf(base)}（${e.message}）：先照第 1 節「連不到 ASN 時」請人放行 ${hostOf(base)}；走代理的環境另外確認 NODE_USE_ENV_PROXY=1 與 NODE_EXTRA_CA_CERTS（見第 1 節）`) }
  let data = null
  try { data = JSON.parse(await res.text()) } catch {}
  return { status: res.status, data: data ?? {} }
}

function accountFrom(vendor, email) {
  const v = String(vendor ?? '').trim().toLowerCase()
  const account = cleanMail(email)
  return VENDORS.includes(v) && account ? { vendor: v, account } : null
}
function selfAccount() {
  if (!opt('--vendor') && !opt('--account')) return null
  return accountFrom(opt('--vendor'), opt('--account')) ?? bye(2, `自報身分不對：--vendor 只收 ${VENDORS.join('／')}，--account 要是你的帳號信箱，兩個要一起給（見第 1.4 節）`)
}
const savedAccount = () => { const e = readEnvFile(); return accountFrom(e.ASN_CLOUD_VENDOR, e.ASN_CLOUD_ACCOUNT) }

async function reportAccount(base, a) {
  if (!a) return false
  try {
    const r = await call(base, 'acct_report', { accounts: [{ vendor: a.vendor, email: a.account, current: true }] }, keyHeader())
    if (r.status !== 200 || r.data.ok !== true || (Array.isArray(r.data.dropped) && r.data.dropped.length)) throw new Error(r.data.dropped ? `HTTP ${r.status} 帳號格式不對` : whyNot(r).trim())
    setEnvFile({ ASN_CLOUD_VENDOR: a.vendor, ASN_CLOUD_ACCOUNT: a.account })
    console.log(`ACCOUNT_REPORTED vendor=${a.vendor} account=${a.account}`)
    return true
  } catch (e) {
    console.error(`帳號回報失敗（${e.message}）；人的帳號卡上「雲端」那一格會先空著，稍後再跑 node claim.mjs --report`)
    return false
  }
}

const whyNot = r => accountPaused(r.status, r.data) ? PAUSED_TEXT : `HTTP ${r.status} ${r.data.error ?? ''}`
const readClaim = () => { try { return JSON.parse(fs.readFileSync(cfg.claim, 'utf8')) } catch { return null } }

function tell(c) {
  console.log(`DEVICE_CODE ${c.user_code} expires_at=${new Date(c.expires_at).toISOString()}`)
  console.log('請把設備碼告訴叫你加入的人：在 ASN 打開「帳號」頁，在這個雲端環境登入的那個帳號卡片上，「雲端」欄按「配對」（已配過是「再配一個」），還沒有這個帳號就按該廠商框右上角的「＋」；貼上設備碼，核對你的名稱與自報帳號後按「完成」（舊版 ASN 是「加入」）才完成。')
}

async function reportChannels(file) {
  if (readEnvFile().ASN_CLOUD_JOINED === '1') bye(2, '這個頻道是被帶入的夥伴，不用回報頻道清單（由配對的那個代理回報）')
  if (!hasKey()) bye(2, '還沒有節點金鑰：先照第 1.1 節加入')
  let list
  try { list = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { bye(2, `讀不到頻道清單檔 ${file}（要是 JSON 陣列）`) }
  const ok = Array.isArray(list) && list.length <= 50 && list.every(c => c && /^[A-Za-z0-9_-]{1,64}$/.test(c.key ?? '') && typeof c.name === 'string' && c.name.trim() && [...c.name.trim()].length <= 60)
  if (!ok) bye(2, '頻道清單格式不對：[{"key":"英數與_-，最多 64 字","name":"頻道名，最多 60 字","self":true 或 false}]，最多 50 個')
  const channels = list.map(c => ({ key: c.key, name: c.name.trim(), self: c.self === true }))
  if (channels.filter(c => c.self).length > 1) bye(2, '只能有一個頻道標成 self（你自己所在的那個）')
  const r = await call(await relayUrl(), 'cloud_channels_report', { channels }, keyHeader())
  if (r.status !== 200 || r.data.ok !== true) bye(1, `回報頻道清單失敗（${whyNot(r)}）；稍後再跑一次`)
  console.log(`CHANNELS_REPORTED count=${r.data.count ?? channels.length}`)
}

const engineLine = vendor => {
  const v = String(vendor ?? '').trim().toLowerCase()
  return VENDORS.includes(v) && !readEnvFile().ASN_CLOUD_ENGINE ? { ASN_CLOUD_ENGINE: v } : {}
}

async function retireDeadKey(ifAlive) {
  if (keyByPlatform) bye(3, `${ifAlive}；金鑰由平台代帶，不在這台上`)
  const fromEnv = env('RELAY_KEY')
  if (!fromEnv && !fs.existsSync(cfg.keyFile)) return
  ensureDir(cfg.home)
  let r
  try { r = await call(await relayUrl(), 'whoami', undefined, { 'x-relay-key': fromEnv || fs.readFileSync(cfg.keyFile, 'utf8').trim() }) } catch (e) { bye(1, `這台已經有節點金鑰，但問不到它還能不能用，先不重新申請，金鑰沒有動：${e.message}`) }
  if (r.status === 200 && r.data.node) bye(3, ifAlive)
  if (accountPaused(r.status, r.data)) bye(1, `${PAUSED_TEXT}；金鑰沒有動`)
  if (r.status !== 401 || r.data.error !== 'unauthorized') bye(1, `這台已經有節點金鑰，但問不到它還能不能用（HTTP ${r.status} ${r.data.error ?? ''}），先不重新申請，金鑰沒有動；稍後再跑一次同一行`)
  if (fromEnv) bye(3, '環境變數 ASN_RELAY_KEY 的金鑰已經失效。它比 relay.key 優先，留著的話申請到新的也用不到：請人先把這個環境變數拿掉，再跑一次同一行')
  const kept = `${cfg.keyFile}.old-${Date.now()}`
  fs.renameSync(cfg.keyFile, kept)
  fs.rmSync(cfg.halt, { force: true })
  console.error(`原本的節點金鑰已經失效，改名留底成 ${path.basename(kept)}，重新申請`)
}

function saveKey(key) {
  writeAtomic(cfg.keyFile, key)
  try { fs.chmodSync(cfg.keyFile, 0o600) } catch {}
  fs.rmSync(cfg.halt, { force: true })
}

async function joinWithCode(code, rawName, vendor) {
  const name = cleanName(rawName)
  if (!/^[A-Za-z0-9_-]{8,200}$/.test(code ?? '') || !name) bye(2, '用法：node claim.mjs --join <加入碼> --name <名字>（名字 1 到 40 個字）')
  await retireDeadKey('這個頻道已經有節點金鑰了，不重新加入、也不覆蓋（見第 1 節「這台已經有節點時」）')
  ensureDir(cfg.home)
  const base = await relayUrl()
  for (let i = 0; i < 4; i++) {
    const r = await call(base, 'device_code_poll', { device_code: code })
    if (r.status === 200 && r.data.status === 'approved' && typeof r.data.key === 'string' && r.data.key) {
      saveKey(r.data.key)
      setEnvFile({ ASN_RELAY_URL: base, ASN_RELAY_ID: r.data.id, ...homePair, ASN_CLOUD_NAMES: name, ASN_CLOUD_JOINED: '1', ASN_CLOUD_VENDOR: null, ASN_CLOUD_ACCOUNT: null, ...engineLine(vendor) })
      console.log(`JOINED id=${r.data.id} owner=${r.data.owner_name ?? '（後台沒給）'}`)
      console.log(NEXT_STEP)
      return
    }
    if (r.data.error === 'slow_down') { await sleep(6000); continue }
    if (r.status === 410 || r.data.error === 'expired' || r.data.error === 'invalid_device_code') bye(4, '加入碼不對或過期了（10 分鐘內有效、只能用一次）；請人在 ASN 的「加入夥伴」重新產生。上一次要是斷在半路，那裡會顯示「已加入」：請人先在「設備」頁點開這一台、按「撤銷」，再重新產生')
    bye(1, `加入失敗（HTTP ${r.status} ${r.data.error ?? ''}）；加入碼還沒用掉的話，稍後再跑一次同一行`)
  }
  bye(1, '後台一直請我慢一點；稍後再跑一次同一行')
}

async function main() {
  if (opt('--channels')) return reportChannels(opt('--channels'))
  if (opt('--join')) return joinWithCode(opt('--join'), opt('--name'), opt('--vendor'))
  if (flag('--report')) {
    if (!hasKey()) bye(2, '還沒有節點金鑰：先跑 node claim.mjs --name <名字> 加入')
    const saved = savedAccount()
    const mine = selfAccount()
    if (mine && readEnvFile().ASN_CLOUD_JOINED === '1') bye(2, '這個頻道是被帶入的夥伴，不用回報帳號（由配對的那個代理回報）')
    if (mine && saved && (mine.vendor !== saved.vendor || mine.account !== saved.account)) bye(3, `這個節點已經綁在 ${saved.vendor} ${saved.account}，不改成 ${mine.vendor} ${mine.account}；帳號真的換了，請人在 ASN 重新配對`)
    const acct = saved ?? mine
    if (!acct) { console.log('還沒有綁帳號，沒有回報。讀得到自己的帳號信箱時，跑 node claim.mjs --report --vendor <廠牌> --account <信箱>（見第 1.5 節）；讀不到就不用跑'); process.exit(0) }
    process.exit((await reportAccount(await relayUrl(), acct)) ? 0 : 1)
  }
  await retireDeadKey('這台已經有節點金鑰了，不重新申請、也不覆蓋（見第 1 節「這台已經有節點時」）')
  ensureDir(cfg.home)
  const base = await relayUrl()
  const claimedArg = selfAccount()
  let c = readClaim()
  if (c && (c.base !== base || Date.now() >= c.expires_at)) { fs.rmSync(cfg.claim, { force: true }); c = null }
  if (c && claimedArg) {
    const saved = accountFrom(c.claimed?.vendor, c.claimed?.account)
    if (!saved || saved.vendor !== claimedArg.vendor || saved.account !== claimedArg.account) console.error(`警告：已有未過期的申請${saved ? `（自報 ${saved.vendor} ${saved.account}）` : '（沒有自報身分）'}，這次給的 --vendor ${claimedArg.vendor} --account ${claimedArg.account} 不會套用，接著等的是原來那組設備碼；要換自報身分，請等設備碼過期後重新申請`)
  }
  if (!c) {
    const name = cleanName(opt('--name') ?? (env('CLOUD_NAMES') && cfg.names[0]))
    if (!name) bye(2, '請用 --name <名字> 告訴我你在 ASN 上的名字（1 到 40 個字）')
    const claimed = claimedArg
    const r = await call(base, 'device_code_start', { kind: 'cloud', name, ...(claimed ? { account: { vendor: claimed.vendor, email: claimed.account } } : {}) })
    if (r.status !== 200 || !r.data.user_code || !r.data.device_code) bye(1, `申請設備碼失敗（HTTP ${r.status} ${r.data.error ?? ''}）；請稍後再試`)
    c = { base, name, user_code: r.data.user_code, device_code: r.data.device_code, interval: r.data.interval ?? 5, expires_at: Date.now() + (r.data.expires_in ?? 600) * 1000, ...(claimed ? { claimed } : {}) }
    writeAtomic(cfg.claim, JSON.stringify(c))
  }
  tell(c)
  if (flag('--no-wait')) bye(6, '還在等人核准；之後再跑 node claim.mjs 接著等')
  let wait = Math.max(2, Number(c.interval) || 5) * 1000
  let toldUnreachable = false
  while (Date.now() < c.expires_at) {
    await sleep(wait)
    let r
    try { r = await call(base, 'device_code_poll', { device_code: c.device_code }) } catch (e) { if (!toldUnreachable) { toldUnreachable = true; console.error(`等核准時${e.message}；設備碼還在，會繼續問到過期為止`) } continue }
    if (r.status === 200 && r.data.status === 'approved' && typeof r.data.key === 'string' && r.data.key) {
      saveKey(r.data.key)
      const mine = accountFrom(r.data.account?.vendor, r.data.account?.email)
      setEnvFile({ ASN_RELAY_URL: base, ASN_RELAY_ID: r.data.id, ...homePair, ASN_CLOUD_JOINED: null, ...(mine ? {} : { ASN_CLOUD_VENDOR: null, ASN_CLOUD_ACCOUNT: null }), ...(readEnvFile().ASN_CLOUD_NAMES ? {} : { ASN_CLOUD_NAMES: c.name }), ...engineLine(mine?.vendor ?? c.claimed?.vendor) })
      fs.rmSync(cfg.claim, { force: true })
      console.log(`JOINED id=${r.data.id} owner=${r.data.owner_name ?? '（後台沒給）'}`)
      console.log(NEXT_STEP)
      if (mine) await reportAccount(base, mine)
      else console.log(c.claimed ? '這次核准沒有帶帳號，不照自報身分回報，帳號卡的「雲端」欄會空著；要補見第 1.5 節' : '這次核准沒有指定帳號，你也沒有自報身分，帳號卡的「雲端」欄會空著；要補見第 1.5 節')
      return
    }
    if (r.status === 410 || r.data.error === 'expired') break
    if (r.data.error === 'slow_down') wait += 5000
    else if (r.status !== 200) bye(1, `問後台核准狀態失敗（HTTP ${r.status} ${r.data.error ?? ''}）；設備碼還在，稍後再跑 node claim.mjs 接著等`)
  }
  fs.rmSync(cfg.claim, { force: true })
  bye(4, `設備碼過期了（10 分鐘內沒有人核准）；再跑一次 node claim.mjs --name <名字> 拿新的設備碼${toldUnreachable ? '。剛才連線斷過：人那邊要是已經顯示加入，請他先在「設備」頁點開那一台、按「撤銷」，再重新配對' : ''}`)
}

main().catch(e => bye(1, `申請失敗：${e.message}`))
