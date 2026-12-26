import { CODE_MERGE, CODE_UNREADABLE, hasCode } from './settings-save.mjs'

export const SAVE_AGAIN_FIRST_MS = 5000
export const SAVE_AGAIN_MS = 30_000
export const SAVE_NOW_BUSY_MS = 1500
export const SAVE_FAIL_ACTION = '再存一次'
export const SAVE_FAIL_ACTION_BUSY = '存檔中…'
const NOT_FULL = Object.freeze([CODE_MERGE, 'settings:too_big', 'settings:shape', 'settings:name'])

const lostText = names => {
  if (!names.includes('chats')) return '改的設定下次打開 ASN 會不見'
  return names.includes('me') ? '改的設定下次打開 ASN 會不見，最近的對話要重新讀' : '最近的對話下次打開 ASN 要重新讀'
}

export const saveFailText = ({ web = false, desk = false, names = ['me'], held = false } = {}) => {
  if (held) return `${desk ? '設定檔被別的程式占用' : '設定檔暫時讀不到'}，還沒存起來。先不要關 ASN，${desk ? '檔案放開後' : '讀得到之後'}會自己存好。`
  const [where, what] = web ? ['網頁版', '空間'] : desk ? ['這台電腦', '硬碟'] : ['這支手機', '空間']
  return `${where}存不進去，可能是${what}滿了。${lostText(names)}；清出空間後會自己存好。`
}

export function createSaveHealth({ reactive = x => x, later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  const st = reactive({ show: false, busy: false, names: ['me'], held: false })
  const failed = new Set(), stuck = new Set(), again = new Map(), told = new Map()
  let waiting = 0, round = 0
  const tell = () => {
    st.show = told.size > 0
    if (!st.show) return
    st.names = [...told.keys()]
    st.held = [...told.values()].every(Boolean)
  }
  const saveAll = () => { for (const name of [...failed]) again.get(name)?.() }
  function retrySoon() {
    if (waiting) return
    const mine = waiting = ++round
    later(() => { if (waiting !== mine) return; waiting = 0; for (const name of failed) stuck.add(name); saveAll() }, st.show ? SAVE_AGAIN_MS : SAVE_AGAIN_FIRST_MS)
  }
  async function kept(name, run) {
    try {
      const r = await run()
      failed.delete(name)
      stuck.delete(name)
      told.delete(name)
      tell()
      if (!failed.size) waiting = 0
      return r
    } catch (e) {
      if (!NOT_FULL.some(code => hasCode(e, code))) {
        failed.add(name)
        if (stuck.has(name)) told.set(name, hasCode(e, CODE_UNREADABLE))
        tell()
        retrySoon()
      }
      throw e
    }
  }
  function saveNow() {
    if (st.busy) return
    st.busy = true
    later(() => { st.busy = false }, SAVE_NOW_BUSY_MS)
    saveAll()
  }
  return {
    st,
    saveNow,
    saveAll,
    watchStore: (name, store) => ({ ...store, save: data => kept(name, () => store.save(data)), patch: fields => kept(name, () => store.patch(fields)) }),
    saveAgain: (name, fn) => { again.set(name, fn) },
  }
}
