import { closeAtEnd } from './_pglite_close.mjs'
import { P, PC, PC2, S, T1, U1, boot, files, one, read, skip } from './_partner_sync_boot.mjs'
import { SNAPSHOT_SQL, compare } from '../tools/schema-lib.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { PARTNER_OPS } from '../functions/_shared/partner_ops.ts'
import { CAPS_KEYS } from '../functions/_shared/asn_presence.ts'
import { BIND_VENDORS } from '../functions/_shared/device_code.ts'
import { REPORT_VENDORS, parseSwitch } from '../functions/_shared/account_switch.ts'

closeAtEnd()
const codex = JSON.parse(fs.readFileSync(new URL('../../shared/vendors/codex.json', import.meta.url), 'utf8'))
const CLAIMED = {
  interrupt: PARTNER_OPS.includes('interrupt'),
  new_chat: PARTNER_OPS.includes('new_chat'),
  codex_resume: ['done', 'partial'].includes(codex.routes.local.items.resume.status) || files.some(f => f.endsWith('_partner_op_resume_codex.sql')),
  cloud_rename: CAPS_KEYS.includes('partner_ops'),
}
const NAME = 'function public.asn_relay_partner_op('
const PATCH = f => /pg_get_functiondef/.test(read(f)) && read(f).includes('asn_relay_partner_op')
const REWRITES = files.filter(f => read(f).toLowerCase().includes(`create or replace ${NAME}`))
const LAST_REWRITE = REWRITES.at(-1)
const rewriteOnly = sql => { const at = sql.toLowerCase().indexOf(`create or replace ${NAME}`); return sql.slice(at, sql.indexOf('$function$;', at) + 11) }

const CODEX = P(1), CLOUD = P(2)
async function seed(db) {
  await db.exec(`
    insert into relay.partners(partner_id, tenant_id, node, current_name, current_session, engine) values
      ('${CODEX}', '${T1}', '${PC}', '小寇', '${S(1)}', 'codex'), ('${CLOUD}', '${T1}', '${PC2}', '小雲', '${S(2)}', 'claude');
    update relay.nodes set kind = 'cloud', launcher = null where id = '${PC2}';
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC2}', '小雲', '0.5.0', 'online', now());
    insert into relay.roster(node, name, engine, seen_at) values ('${PC2}', '小雲', 'claude', now());`)
  await one(db, 'public.asn_relay_set_node_caps($1, $2::jsonb)', [PC2, '{"partner_ops":1}'])
}
async function accepted(db) {
  const ask = async (op, partnerId, called = null, newName = null) =>
    (await one(db, 'public.asn_relay_partner_op($1, $2, $3, $4, $5, $6, null, null, $7)', [PC, U1, partnerId === CLOUD ? PC2 : PC, called, op, newName, partnerId])).error ?? 'ok'
  const got = {
    interrupt: await ask('interrupt', null, '沒有這位') !== 'bad_request',
    new_chat: await ask('new_chat', null, '沒有這位') !== 'bad_request',
    codex_resume: await ask('resume', CODEX) !== 'not_claude',
    cloud_rename: await ask('rename', CLOUD, null, '小雲二號') === 'ok',
  }
  assert.equal(await ask('bogus', null, '沒有這位'), 'bad_request')
  await db.exec('delete from relay.partner_ops')
  return got
}

test('#1917 下令的函式：畫面、後台和狀態表說做得到的，照檔名順序套完都還在', { skip }, async () => {
  const db = await boot(() => true)
  await seed(db)
  assert.deepEqual(await accepted(db), CLAIMED)
})

const MAY_REWRITE = ['20261023100000', '20261028100000', '20261028210000', '20261123120000', '20261125410000', '20261129800000', '20261130600000', '20261208170000', '20261208190000', '20261227560000']
test('#1917 下令的函式只准在現有那一版上換一小段：整支重寫的檔晚到，會把後面幾支加的蓋掉而且不報錯', () => {
  assert.deepEqual(REWRITES.map(f => f.slice(0, 14)), MAY_REWRITE, '新的資料庫檔請用 pg_get_functiondef 換掉一小段，檔號用最新的')
})

test('#1917 整支重寫的檔後套：發版前的對帳看得出來；把後面那幾支再套一次（參數換過的就拿掉多出來的那支）就一字不差補回來', { skip }, async () => {
  const wide = files.find(f => f > LAST_REWRITE && PATCH(f) && /create or replace function public\./i.test(read(f))) ?? '~'
  const patches = files.filter(f => f > LAST_REWRITE && (PATCH(f) || (f > wide && /pg_get_functiondef/.test(read(f)))))
  assert.ok(patches.length > 0)
  const rewritten = f => [...read(f).matchAll(/create or replace function ([a-z_.]+)\s*\(/gi)].map(m => m[1].toLowerCase())
  const latest = new Map()
  for (const f of files) for (const fn of rewritten(f)) latest.set(fn, f)
  let replay = [...patches]
  for (;;) {
    const extra = [...new Set(replay.flatMap(rewritten).map(fn => latest.get(fn)))].filter(f => !replay.includes(f))
    if (!extra.length) break
    replay = [...replay, ...extra].sort()
  }
  const db = await boot(() => true)
  const snap = async () => (await db.query(fs.readFileSync(SNAPSHOT_SQL, 'utf8'))).rows[0].snapshot
  const want = { schema: await snap(), origin: new Map(), removed: new Map() }
  await db.exec(rewriteOnly(read(LAST_REWRITE)))
  const late = await snap()
  const revived = Object.keys(late.functions).filter(key => !(key in want.schema.functions))
  for (const key of revived) want.removed.set(`functions ${key}`, LAST_REWRITE)
  const lost = compare(want, late)
  assert.deepEqual(lost.map(d => [d.key.split('(')[0], d.kind]), [['public.asn_relay_partner_op', revived.length ? 'extra' : 'different']])
  if (revived.length) await db.exec(revived.map(key => `drop function ${key};`).join('\n'))
  else for (const f of replay) await db.exec(read(f))
  assert.deepEqual(compare(want, await snap()), [])
})

const TAKES_GROK = /add constraint account_switches_vendor_check check \(vendor in \([^)]*'grok'/
const GROK_STUCK = files.some(f => TAKES_GROK.test(read(f))) ? [] : ['grok']

test('#1917 從別台切換帳號：後台放行的廠牌，照檔名順序套完真的存得進指令表；沒放行的資料庫也不收', { skip }, async () => {
  const db = await boot(() => true)
  const asked = [...REPORT_VENDORS]
  const edge = asked.filter(vendor => parseSwitch({ node: PC2, vendor, email: 'a@x.tw' }).error !== 'bad_vendor')
  await db.exec(`
    insert into relay.asn_presence(node, window_name, version, status, updated_at) values ('${PC2}', '小雲', '0.5.0', 'online', now());
    insert into relay.asn_accounts(node, accounts) values ('${PC2}', '${JSON.stringify(asked.map(vendor => ({ vendor, email: 'a@x.tw' })))}');`)
  const saved = [], stuck = []
  for (const vendor of asked) {
    const r = await one(db, 'public.asn_relay_acct_switch($1, $2, $3, $4, $5)', [PC, PC2, vendor, 'a@x.tw', U1])
      .catch(e => { assert.match(String(e.message), /account_switches_vendor_check/); return { stuck: true } })
    if (r.stuck) stuck.push(vendor)
    else if (r.id) saved.push(vendor)
    else assert.equal(r.error, 'bad_vendor', `${vendor} ${JSON.stringify(r)}`)
    await db.exec('delete from relay.account_switches')
  }
  assert.deepEqual(stuck, GROK_STUCK)
  assert.deepEqual([...saved, ...stuck].sort(), [...edge].sort())
})

test('#1917 雲端代理登入時自報廠牌：後台放行的，照檔名順序套完開碼和核准都收；沒放行的不收', { skip }, async () => {
  const db = await boot(() => true)
  const start = (key, vendor) => one(db, "public.asn_device_code_start(p_ip_hash => $1, p_device_hash => $2, p_user_hash => $3, p_interval => 5, p_kind => 'cloud', p_label => '小雲', p_claim_vendor => $4, p_claim_account => $5)", [`ip-${key}`, `dev-${key}`, `usr-${key}`, vendor, vendor && 'a@x.tw'])
  const approve = (key, vendor) => one(db, "public.asn_device_code_approve(p_user => $1, p_user_hash => $2, p_node_id => null, p_name => null, p_bell_topic => $3, p_vendor => $4, p_account => 'a@x.tw')", [U1, `usr-${key}`, `bell-${key}`, vendor])
  const started = [], approved = []
  for (const vendor of REPORT_VENDORS) {
    if ((await start(vendor, vendor)).error !== 'bad_request') started.push(vendor)
    await start(`bind-${vendor}`, null)
    const r = await approve(`bind-${vendor}`, vendor)
    if (r.bind_vendor === vendor) approved.push(vendor)
    else assert.equal(r.error, 'bad_request', `${vendor} ${JSON.stringify(r)}`)
  }
  assert.deepEqual(started.sort(), [...BIND_VENDORS].sort())
  assert.deepEqual(approved.sort(), [...BIND_VENDORS].sort())
})
