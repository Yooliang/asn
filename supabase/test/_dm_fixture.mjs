import { fastPGlite, track } from './_pglite_close.mjs'
import { SUPABASE_STUBS, migrationFiles, readMigration, runnable } from '../tools/schema-lib.mjs'

export const U1 = '11111111-1111-1111-1111-111111111111', U2 = '22222222-2222-2222-2222-222222222222'
export const T1 = 'aaaaaaaa-0000-0000-0000-000000000001', T2 = 'aaaaaaaa-0000-0000-0000-000000000002'
export const PHN = 'phn7a1', PC = 'dsk8c3', W1 = 'wrk9b2', W2 = 'wrk9b3', WEB = 'web1d4', CLD = 'cld2e5', Q2 = 'oth3c4', QW = 'oth4d5'
export const P1 = 'p_00000000000000000001', P2 = 'p_00000000000000000002', P9 = 'p_00000000000000000009'
export const ME = `u:${U1}`, HIM = `u:${U2}`, AI1 = `p:${P1}`, AI2 = `p:${P2}`, AI9 = `p:${P9}`

const SEED = `
  insert into auth.users(id, email) values ('${U1}', 'a@x.y'), ('${U2}', 'b@x.y');
  insert into relay.tenants(id, owner_user, owner_name) values ('${T1}', '${U1}', '甲'), ('${T2}', '${U2}', '乙');
  insert into relay.nodes(id, name, key_hash, bell_topic, role, tenant_id, owner_user, status, machine, platform, kind, created_via, created_at, last_seen_at) values
    ('${PHN}', '手機', 'k1', 'bell-phn', 'member', '${T1}', '${U1}', 'active', '手機', 'android', null, null, now() - interval '100 days', now()),
    ('${PC}', '桌機', 'k2', 'bell-pc', 'member', '${T1}', '${U1}', 'active', '桌機', 'windows', 'host', null, now() - interval '100 days', now()),
    ('${W1}', '家用機', 'k3', 'bell-w1', 'member', '${T1}', '${U1}', 'active', '工作機', 'linux', 'host', null, now() - interval '100 days', now()),
    ('${W2}', '辦公機', 'k4', 'bell-w2', 'member', '${T1}', '${U1}', 'active', '工作機', 'linux', 'host', null, now() - interval '100 days', now()),
    ('${WEB}', '瀏覽器', 'web:k5', 'bell-web', 'member', '${T1}', '${U1}', 'active', null, 'web', 'web', 'web-login', now() - interval '100 days', now()),
    ('${CLD}', '雲端', 'k6', 'bell-cld', 'member', '${T1}', '${U1}', 'active', null, null, 'cloud', 'cloud-invite', now() - interval '100 days', now()),
    ('${Q2}', '乙的手機', 'k7', 'bell-q2', 'member', '${T2}', '${U2}', 'active', '手機', 'android', null, null, now() - interval '100 days', now()),
    ('${QW}', '乙的電腦', 'k8', 'bell-qw', 'member', '${T2}', '${U2}', 'active', '電腦', 'linux', 'host', null, now() - interval '100 days', now());
  insert into relay.partners(partner_id, tenant_id, node, current_name) values ('${P1}', '${T1}', '${W1}', 'p01'), ('${P2}', '${T1}', '${W2}', 'p02'), ('${P9}', '${T2}', '${QW}', 'q09');
  insert into relay.roster(node, name, engine, seen_at) values ('${W1}', 'p01', 'claude', now()), ('${W2}', 'p02', 'claude', now()), ('${QW}', 'q09', 'claude', now()), ('${W1}', 'loose', 'claude', now());
  insert into relay.asn_presence(node, window_name, version, status, kind) values ('${PC}', '桌機的畫面', '0.4.0', 'online', null), ('${CLD}', '黑輪', '0.4.0', 'online', 'headless');`

export const rpcOf = db => async (fn, args) => {
  const keys = Object.keys(args)
  return (await db.query(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) r`, keys.map(k => args[k]))).rows[0].r
}
export const one = async (db, sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0]
export const all = async (db, sql, args = []) => (await db.query(sql, args)).rows

export async function dmFixture() {
  const PGlite = await fastPGlite()
  const dumps = new Map()
  const build = async upto => {
    const db = new PGlite()
    try {
      await db.exec(SUPABASE_STUBS)
      for (const f of migrationFiles().filter(name => upto === null || name < upto)) await db.exec(runnable(readMigration(f)))
      await db.exec(SEED)
      return await db.dumpDataDir('none')
    } finally { await db.close() }
  }
  const dump = upto => {
    if (!dumps.has(upto)) dumps.set(upto, build(upto))
    return dumps.get(upto)
  }
  const open = async ({ upto = null, mutate = {} } = {}) => {
    const db = track(new PGlite({ loadDataDir: await dump(upto) }))
    for (const [f, cut] of Object.entries(mutate)) {
      const src = readMigration(f)
      const sql = cut(src)
      if (sql === src) throw new Error(`${f} 沒有改到`)
      await db.exec(runnable(sql))
    }
    return { db, rpc: rpcOf(db) }
  }
  return { open, skip: PGlite ? false : '沒有安裝 @electric-sql/pglite' }
}
