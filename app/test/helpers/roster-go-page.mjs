import fs from 'node:fs'
import { waitFor } from './wait-for.mjs'
import { openPage, out } from './whole-page.mjs'

const width = Number(process.argv[2])
const { W } = openPage('pages/list/list.html', { source: fs.readFileSync(0, 'utf8'), width })
await import('../../ui/pages/list/list.js')
const { partnerDlg } = await import('../../ui/pages/list/partner-dialog.mjs')
const { askLocalNotice } = await import('../../ui/pages/list/core-roster.mjs')
const { LAUNCH_KIND } = await import('../../ui/lib/notice/notice-local.mjs')

const picked = key => [...W.document.querySelectorAll('[role="tab"][aria-selected="true"]')].some(b => b.classList.contains(`ttab-${key}`))
const leave = async key => {
  W.document.querySelector(`.ttab-${key}`).click()
  await waitFor(() => picked(key), { timeout: 20_000, what: `切到 ${key}` })
}
await waitFor(() => W.document.querySelector('.ttab-notice'), { timeout: 20_000, what: '名單頁開好' })
const result = {}
await leave('notice')
askLocalNotice({ kind: LAUNCH_KIND }, 'roster')
result.fromNotice = await waitFor(() => picked('partners'), { what: '通知列的看名單' })
await leave('notice')
Object.assign(partnerDlg, { open: true, progress: { id: 'L1', vphase: 'waiting', text: '還沒看到', stopped: true, stuck: '', reached: 5 } })
const button = await waitFor(() => [...W.document.querySelectorAll('.partner-dlg button')].find(b => b.textContent.trim() === '看名單'), { what: '看名單的按鈕' })
button.click()
await waitFor(() => !W.document.querySelector('.partner-dlg'), { what: '框關掉' })
result.fromDialog = await waitFor(() => picked('partners'), { what: '到夥伴名單' }).catch(() => false)
out(JSON.stringify(result))
process.exit(0)
