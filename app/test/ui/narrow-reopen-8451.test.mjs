import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'
import { tableFor } from '../smoke/smoke-inject.mjs'
import { deskMe, storeWithMe } from '../smoke/smoke-me.mjs'

const PID = 'p_' + '1'.repeat(20)

test('#8451 窄畫面重開，畫面停在上次的對話：瀏覽記錄有一筆可以退', async () => {
  const table = {
    relay_list: { members: [{ id: 'W', agents: [{ name: '佩佩', status: 'idle', partner_id: PID, cwd_label: 'x' }] }] }, relay_inbox: { messages: [] }, relay_chat_history: { messages: [] },
    relay_read_sync: { marks: {} }, relay_rooms: { rooms: [] }, window_watched: true, main_visible: true, relay_sent_status: [],
    store_load: storeWithMe(tableFor({ name: 'live', page: '', state: { signedIn: true } }), deskMe({ tabs: [`W/${PID}`], active: `W/${PID}` })),
  }
  const page = await openPage('pages/list/list.html', { state: { signedIn: true }, table, width: 390 })
  const { narrowColumn } = await import('../../ui/pages/list/core-roster.mjs')
  await waitFor(() => narrowColumn() === 'chat', { timeout: 8000, what: '回到上次的對話' })
  await waitFor(() => page.win.history.state?.asnNarrow === 'narrow-chat', { timeout: 2000, what: '補上返回用的那一筆' })
  assert.equal(narrowColumn(), 'chat')
})
