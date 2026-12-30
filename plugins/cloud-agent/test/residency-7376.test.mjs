import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { startFakeRelay, FAKE_KEY } from '../../../supabase/test/_skill_fake_relay.mjs'
import { cleanEnv, install, sleep, tmp } from './_helpers.mjs'

const reported = async more => {
  const st = await startFakeRelay({ node: 'cloudx' }), d = tmp()
  let child = null
  try {
    install(d)
    child = spawn(process.execPath, [path.join(d, 'recv.mjs')], { env: cleanEnv({ ASN_CLOUD_HOME: d, ASN_RELAY_URL: st.url, ASN_RELAY_ID: 'cloudx', ASN_RELAY_KEY: FAKE_KEY, ASN_RELAY_ANON_KEY: 'fake-anon', ASN_RECV_POLL_MS: '300', ...more }), stdio: 'ignore', windowsHide: true })
    for (let i = 0; i < 100 && !st.presences.length; i++) await sleep(100)
    return st.presences[0]?.caps
  } finally { child?.kill(); await sleep(50); await st.close(); fs.rmSync(d, { recursive: true, force: true }) }
}

test('#7376 recv.mjs：平常報常駐；設了 ASN_CLOUD_RESIDENT=0 就報工作時才在', async () => {
  assert.deepEqual(await reported({}), { cloud_presence: 1, residency: 1 })
  assert.deepEqual(await reported({ ASN_CLOUD_RESIDENT: '1' }), { cloud_presence: 1, residency: 1 })
  assert.deepEqual(await reported({ ASN_CLOUD_RESIDENT: '0' }), { cloud_presence: 1, residency: 2 })
})
