import { openDownloadsOnPhone, savePhotoOnPhone } from '../../ui/lib/mobile/mobile.mjs'
import { androidBridge } from '../../ui/shells/android-bridge.mjs'
import { createPhoneSaved } from '../../ui/lib/mobile/mobile-saved.mjs'

const ITEM_URI = /^content:\/\/media\/external\/downloads\/[0-9]{1,20}$/
const baseName = p => String(p).split('/').pop()
export const itemUri = n => `content://media/external/downloads/${n}`

/**
 * opts.shell：false＝沒有外殼（一般瀏覽器）。
 * 回傳：api（給 ChatPane 的 photoApi）、calls、store（系統下載清單：位址 → 顯示名稱）、table（Rust 的存檔位置表：附件編號 → { label, uri? }）、
 * mode（still：'real'｜'throw'｜'garbage'｜'wrong-order'｜'unknown'｜'missing'；exportFail：true 或原因代碼；exportDetail：失敗時外殼給的原文；openFail：true 或原因代碼；cancel）、
 * deleteInFiles(name)＝使用者在「檔案」App 把那個項目刪掉、moveInFiles(name)＝搬到別的資料夾（系統清單裡仍是同一個項目）
 */
export function phoneStack({ shell = true, logs = [] } = {}) {
  const store = new Map(), table = new Map()
  const calls = { rustSave: [], rustState: [], rustRecord: [], export: [], still: [], open: 0 }
  const mode = { still: 'real', exportFail: false, exportDetail: '', openFail: false, cancel: false }
  const failure = (flag, detail = '') => JSON.stringify({ error: typeof flag === 'string' ? flag : 'failed', detail })
  let next = 1000

  const asnAndroid = {
    vibrate() {},
    exportFile(path) {
      calls.export.push(path)
      if (mode.exportFail) return failure(mode.exportFail, mode.exportDetail)
      const want = baseName(path)
      const taken = new Set(store.values())
      const dot = want.lastIndexOf('.')
      let shown = want
      for (let n = 1; taken.has(shown); n++) shown = dot > 0 ? `${want.slice(0, dot)} (${n})${want.slice(dot)}` : `${want} (${n})`
      const uri = itemUri(++next)
      store.set(uri, shown)
      return JSON.stringify({ label: `下載/ASN/${shown}`, uri })
    },
    exportedStillThere(json) {
      const uris = JSON.parse(json)
      calls.still.push([...uris])
      if (mode.still === 'throw') throw new Error('系統忙')
      if (mode.still === 'garbage') return '不是 JSON'
      if (mode.still === 'missing') return undefined
      const out = uris.map((uri, i) => ({ uri, state: i >= 50 || typeof uri !== 'string' || !ITEM_URI.test(uri) ? 'unknown' : mode.still === 'unknown' ? 'unknown' : store.has(uri) ? 'here' : 'gone' }))
      if (mode.still === 'wrong-order') out.reverse()
      return JSON.stringify(out)
    },
    openDownloads() {
      calls.open += 1
      return mode.openFail ? failure(mode.openFail, 'ActivityNotFoundException') : '{"ok":true}'
    },
  }

  const rust = {
    save: async (id, name) => { calls.rustSave.push([id, name]); return mode.cancel ? null : `/data/user/0/tw.yooliang.asn/files/.irori-asn/received/${name}` },
    savedState: async ids => {
      calls.rustState.push([...ids])
      return ids.filter(id => table.has(id)).map(id => ({ id, state: 'here', can_open: false, ...(table.get(id).uri ? { uri: table.get(id).uri } : {}) }))
    },
    savedRecord: async (id, label, uri) => {
      calls.rustRecord.push([id, label, uri])
      table.set(id, { label, ...(typeof uri === 'string' && ITEM_URI.test(uri) ? { uri } : {}) })   // Rust：格式不合的位址當作沒有
    },
  }

  const win = shell ? { AsnAndroid: asnAndroid } : {}
  const bridge = androidBridge(win, { log: m => logs.push(m) })
  const phone = createPhoneSaved({
    api: rust,
    exportSaved: path => savePhotoOnPhone(path, bridge),
    stillThere: uris => bridge?.exportedStillThere(uris) ?? null,
    log: m => logs.push(m),
  })
  const api = { fetch: async () => ({ name: 'x', mime: 'image/webp', data_url: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>' }), save: phone.save, reveal: async () => openDownloadsOnPhone(bridge), savedState: phone.savedState, savedRecord: phone.savedRecord, share: async () => {} }

  const itemOfFile = fileLeaf => [...store].find(([, leaf]) => leaf === fileLeaf)?.[0]   // 系統下載清單裡顯示的檔名（不是夥伴名）找項目位址
  return {
    api, calls, store, table, mode, logs, rust, bridge, asnAndroid, phone,
    deleteInFiles: fileLeaf => store.delete(itemOfFile(fileLeaf)),
    moveInFiles: () => {},   // 搬到別的資料夾：系統清單裡的項目還是同一個，什麼都不用改
  }
}
