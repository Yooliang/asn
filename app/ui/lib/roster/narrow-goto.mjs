import { acctPage, guidePage } from '../mobile/mobile-fourth.mjs'
import { normalizeCatKey } from '../settings/settings-cats.mjs'
import { openNarrowCat } from './narrow-settings-view.mjs'

export function createNarrowGoto({ column, back, settled, fourth, st, setSt, openWide, showNoticeTab, shown, hasDevice = () => false, aim = () => {}, pickWide = () => {} }) {
  async function toList() {
    if (column() !== 'chat') return
    back()
    await settled()
  }

  function openDevice(node) {
    if (st.viewing && st.fourth?.page?.kind === 'acct') fourth.pushLayer(acctPage(node))
  }

  async function panel(kind, key, node) {
    const known = Boolean(node) && hasDevice(node)
    if (known) aim(node)
    if (column() === '') {
      if (!known) return openWide(kind, key)
      await openWide(kind, key, node)
      return pickWide(node)
    }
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
