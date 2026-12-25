import assert from 'node:assert/strict'
import { migrationFiles, readMigration } from '../tools/schema-lib.mjs'
import { dmFixture, one, all, U1, T1, PHN, PC, W1, W2, WEB, P1, ME, AI1 } from './_dm_fixture.mjs'
import { relayEntry } from './_relay_entry_pair.mjs'

export const PHONE_WIN = '手機畫面', PC_WIN = '桌機的畫面'

const moved = async (w, { rows, body = '搬過來的', from = ME, to = AI1, fromNode = PHN }) => {
  const at = "now() - interval '1 hour'"
  const alias = await one(w.db, `select public.asn_person_alias('${U1}')`)
  const { room } = await w.rpc('asn_relay_pair_open', { p_node: PHN, p_label: null, p_signed_user: U1, p_peer_person: false, p_peer_partner: P1, p_peer_node: null, p_peer_label: null })
  const mine = from === ME
  for (const r of rows) {
    await w.db.query(`insert into relay.messages(id, from_node, from_agent, to_node, to_agent, body, tenant_id, created_at, person_user, owner_signed, fanout_id) values ($1, $2, $3, $4, $5, $6, '${T1}', ${at}, '${U1}', $7, $8)`,
      [r.id, fromNode, mine ? alias : 'p01', r.node, r.agent, body, mine, r.head ?? null])
  }
  const seq = await one(w.db, 'update relay.rooms set last_seq = last_seq + 1 where id = $1 returning last_seq::int', [room])
  await w.db.query(`insert into relay.room_messages(room_id, seq, from_member, trust, body, at, from_kind, from_identity, from_node, owner_signed, legacy_id) values ($1, $2, $3, 'member', $4, ${at}, $5, $6, $7, $8, $9)`,
    [room, seq, '~' + from, body, mine ? 'human' : 'ai', from, fromNode, mine, rows[0].id])
  for (const r of rows) await w.db.query('insert into relay.dm_legacy_ids(legacy_id, room_id, seq) values ($1, $2, $3)', [r.id, room, seq])
  return { room, seq, to }
}

export const tick = db => db.exec('select pg_sleep(0.002)')

const tail = async (w, { room, from, node, label, count }) => {
  for (let i = 1; i <= count; i++) {
    const { seq } = await one(w.db, `select relay.pair_put($1, $2, $3, $4, false, $5, null, null, null, null, false, null, false)`, [room, from, node, label, `第 ${i} 封`])
    await w.db.query(`update relay.room_messages set at = greatest(now(), (select max(at) from relay.room_messages)) + interval '1 millisecond' where room_id = $1 and seq = $2`, [room, seq])
  }
}

export function rowIds(out) {
  const seen = new Map()
  return JSON.stringify(out, null, 1).replace(/"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}"/g, m => { if (!seen.has(m)) seen.set(m, `"編號${seen.size}"`); return seen.get(m) }).replace(/"\d{4}-\d\d-\d\dT[^"]+"/g, '"時間"')
}

export async function compatWorlds() {
  const { open, skip } = await dmFixture()
  const world = async ({ on = true, ...opts } = {}) => {
    const { db, rpc } = await open(opts)
    await db.exec('update relay.asn_presence set updated_at = now(); update relay.roster set seen_at = now(); update relay.nodes set last_seen_at = now()')
    await db.exec(`insert into relay.asn_presence(node, window_name, version, status, kind) values
      ('${PHN}', '${PHONE_WIN}', '0.4.0', 'online', null), ('${WEB}', 'web', '0.4.0', 'online', null)`)
    const turn = v => rpc('asn_relay_dm_rooms_set', { p_user: U1, p_on: v })
    if (on) await turn(true)
    const entry = relayEntry(db, rpc)
    const e = { ...entry, call: async (...args) => { await tick(db); return entry.call(...args) } }
    const ok = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r)); return r.body }
    const win = name => encodeURIComponent(name)
    const cli = (node, name) => ({
      send: (to_node, to_agent, body, x = {}) => e.call(node, null, 'send', { to_node, to_agent, from_agent: name, body, ...x }),
      recv: async () => (await ok(e.call(node, null, `inbox&agent=${win(name)}`))).messages,
      peek: () => ok(e.call(node, null, `inbox_peek&agent=${win(name)}`)),
      ack: ids => ok(e.call(node, null, `ack&agent=${win(name)}`, { ids })),
      status: ids => ok(e.call(node, null, 'sent_status', { ids })).then(r => r.status),
    })
    const bridge = node => ({
      pull: async (exclude = []) => (await ok(e.call(node, null, exclude.length ? `inbox&exclude=${exclude.map(win).join(',')}` : 'inbox'))).messages,
      ack: ids => ok(e.call(node, null, 'ack', { ids })),
    })
    const screen = (node, name, user = U1) => ({
      send: (to_node, to_agent, body, x = {}) => e.call(node, user, 'send', { to_node, to_agent, from_agent: name, body, as_person: true, ...x }),
      recv: async () => (await ok(e.call(node, user, name === null ? 'inbox' : `inbox&agent=${win(name)}`))).messages,
      ack: ids => ok(e.call(node, user, name === null ? 'ack' : `ack&agent=${win(name)}`, { ids })),
      status: ids => ok(e.call(node, user, 'sent_status', { ids })).then(r => r.status),
      history: (x = {}) => ok(e.call(node, user, 'chat_history', { node: W1, agent: 'p01', partner_id: P1, ...x })).then(r => r.messages),
    })
    const w = { db, rpc, e, ok, turn, bridge, cli, screen, phone: screen(PHN, PHONE_WIN), pc: screen(PC, PC_WIN), web: screen(WEB, null), ai1: cli(W1, 'p01'), ai2: cli(W2, 'p02'), w1: bridge(W1), w2: bridge(W2) }
    w.moved = x => moved(w, x)
    w.tail = x => tail(w, x)
    w.stored = () => one(db, 'select count(*)::int from relay.messages')
    w.letters = () => all(db, 'select room_id, seq, from_identity, from_node, body, reply_to_seq, reply_to_legacy, legacy_id, client_id, voice, owner_signed, trust, expects_reply, forwarded_from from relay.room_messages order by at, seq')
    return w
  }
  return { open, skip, world }
}

export const bare = sql => sql.split('\n').filter(l => !/^\s*--/.test(l)).map(l => l.replace(/;\s+--\s.*$/, ';')).join('\n')
export const fnOf = (sql, name) => {
  const text = sql.replace(/as \$\w*\$\n/gi, m => m.slice(0, 3) + '$function$\n').replace(/\n\$\w*\$;/g, () => '\n$function$;')
  const at = [`create or replace function ${name}(`, `create function ${name}(`].map(h => text.toLowerCase().indexOf(h)).filter(i => i >= 0)
  return at.length ? text.slice(text.indexOf('function', at[0]), text.indexOf('\n$function$;', at[0])) : null
}
export function lastBody(name, upto) {
  for (const f of migrationFiles().filter(f => f < upto).reverse()) {
    const text = bare(readMigration(f))
    const own = fnOf(text, name) ?? (f < '20261023040000' ? fnOf(text, name.replace('asn_relay_', 'irori_relay_')) : null)
    if (own) return own.replaceAll('irori_relay_', 'asn_relay_')
  }
}
