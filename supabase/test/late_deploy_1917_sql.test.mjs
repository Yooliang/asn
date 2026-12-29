import { boot, files, read, rows, skip } from './_partner_sync_boot.mjs'
import { closeAtEnd } from './_pglite_close.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

closeAtEnd()

const LATE = [
  '20261223610000_roster_state_source.sql',
  '20261224475000_roster_progress_at.sql',
  '20261228110100_cloud_partner_ops.sql',
  '20261228801000_partner_op_resume_codex.sql',
  '20261228802000_acct_switch_codex.sql',
  '20261228805000_cloud_claim_gemini.sql',
  '20261228806000_partner_pi_auth.sql',
  '20261229110000_setup_login_window.sql',
].filter(f => files.includes(f))

const functions = async db => Object.fromEntries((await rows(db, `
  select p.oid::regprocedure::text fn, p.proacl::text acl, pg_get_functiondef(p.oid) def
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'relay') and p.prokind = 'f'`)).map(r => [r.fn, r]))

test('#1917 實跑：主線的先部署、這幾支後補，函式和照號碼順序套的一模一樣', { skip }, async () => {
  assert.ok(LATE.length)
  const inOrder = await boot(() => true)
  const late = await boot(f => !LATE.includes(f))
  for (const f of LATE) await late.exec(read(f))
  const [a, b] = [await functions(inOrder), await functions(late)]
  assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort())
  for (const fn of Object.keys(a)) {
    assert.equal(b[fn].acl, a[fn].acl, fn)
    assert.equal(b[fn].def, a[fn].def, fn)
  }
})
