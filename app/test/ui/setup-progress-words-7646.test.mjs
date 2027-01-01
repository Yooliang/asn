import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openPage } from '../helpers/live-page.mjs'
import { waitFor } from '../helpers/wait-for.mjs'

const CUT = 'error sending request for url (https://downloads.claude.ai/claude-code-releases/stable)'
const ENGLISH = /error|https?:|os error|\(os/i

const page = await openPage('pages/setup-progress/setup-progress.html', { state: { signedIn: true }, table: { setup_progress_snapshot: [{ phase: 'job', job: 'here', name: '' }] } })
const lines = () => page.doc.querySelector('.sp-body')?.textContent ?? ''
await waitFor(() => (globalThis.__smokeListeners?.['agent-setup-remote'] ?? []).length > 0, { what: '小窗接上事件' })

const shown = async (event, payload) => {
  await page.emit(event, { phase: 'reset', job: 'here', name: '' })
  await page.emit(event, payload)
  return lines()
}

test('#7646 真的進度小窗：安裝時斷網，結果寫白話，不寫英文和網址，記錄檔有原文', async () => {
  for (const event of ['agent-setup', 'agent-setup-remote']) {
    page.logged.length = 0
    const text = await shown(event, { phase: 'done', ok: false, text: `連不上官方下載網站：${CUT}` })
    assert.ok(text.includes('這次沒有完成安裝並登入'), text)
    assert.ok(text.includes('連不上官方下載網站，請檢查網路'), text)
    assert.doesNotMatch(text, ENGLISH)
    assert.ok(page.logged.some(l => l.startsWith('[ASN]') && l.includes(CUT)), '記錄檔要有原文')
  }
})

test('#7646 真的進度小窗：下載到一半斷線、等太久、原文很長，也都是白話；原本的中文一字不動', async () => {
  const cases = {
    '下載中斷：error decoding response body': '下載中斷：連不上，請檢查網路',
    [`連不上官方下載網站：${CUT}：${'x'.repeat(200)}：operation timed out`]: '連不上官方下載網站，請檢查網路（逾時）',
    '官方下載網站回 503（網址不在預期內或服務暫時不可用）': '官方下載網站回 503（網址不在預期內或服務暫時不可用）',
    '你在手機上拒絕了這次登入': '你在手機上拒絕了這次登入',
  }
  for (const [raw, want] of Object.entries(cases)) {
    await shown('agent-setup', { phase: 'done', ok: false, text: raw })
    assert.equal(page.doc.querySelector('.sp-line').textContent, want)
  }
})

test('#7646 真的進度小窗：進度行和重裝說明也擋', async () => {
  assert.doesNotMatch(await shown('agent-setup', { phase: 'installing', text: `下載失敗：${CUT}` }), ENGLISH)
  assert.doesNotMatch(await shown('agent-setup', { phase: 'done', ok: false, text: '沒有完成', replaced: `重新安裝失敗：${CUT}` }), ENGLISH)
})
