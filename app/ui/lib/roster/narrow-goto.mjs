import { acctPage, guidePage } from '../mobile/mobile-fourth.mjs'
import { normalizeCatKey } from '../settings/settings-cats.mjs'
import { openNarrowCat } from './narrow-settings-view.mjs'

export function createNarrowGoto({ column, back, settled, fourth, st, setSt, openWide, showNoticeTab, shown, hasDevice = () => false }) {
  async function toList() {
    if (column() !== 'chat') return
    back()
    await settled()
  }

  function openDevice(node) {
    if (st.viewing && st.fourth?.page?.kind === 'acct') fourth.pushLayer(acctPage(node))
  }

  async function panel(kind, key, node) {
    if (column() === '') return openWide(kind, key)
    await toList()
    fourth.whenIdle(() => {
      if (kind === 'guide') { fourth.open(guidePage()); return }
      openNarrowCat(fourth, setSt, normalizeCatKey(key))
      if (node && hasDevice(node)) fourth.whenIdle(() => openDevice(node))
    })
  }

  async function noticeList() {
    showNoticeTab()
    fourth.whenIdle(() => {
      const drop = () => { st.fourth = null }
      if (st.viewing) fourth.leave({ run: drop }); else drop()
    })
    await toList()
    await shown()
  }

  return { panel, noticeList }
}
