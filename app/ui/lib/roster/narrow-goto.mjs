import { guidePage } from '../mobile/mobile-fourth.mjs'
import { normalizeCatKey } from '../settings/settings-cats.mjs'
import { openNarrowCat } from './narrow-settings-view.mjs'

export function createNarrowGoto({ column, back, settled, fourth, st, setSt, openWide, showNoticeTab, shown }) {
  async function toList() {
    if (column() !== 'chat') return
    back()
    await settled()
  }

  async function panel(kind, key) {
    if (column() === '') return openWide(kind, key)
    await toList()
    fourth.whenIdle(() => { if (kind === 'guide') fourth.open(guidePage()); else openNarrowCat(fourth, setSt, normalizeCatKey(key)) })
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
