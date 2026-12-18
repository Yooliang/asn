const TYPES = [
  { type: 'longtask', name: '長任務' },
  { type: 'long-animation-frame', name: '長影格' },
]

const baseOf = url => String(url ?? '').split(/[?#]/)[0].split('/').pop()

const invokerText = invoker => String(invoker ?? '').replace(/\[[^\]]*\]/g, '').replace(/[a-z][a-z0-9+.-]*:\S+/gi, m => baseOf(m)).slice(0, 60)

const scriptsText = entry => {
  const list = Array.isArray(entry.scripts) ? entry.scripts.slice(0, 3) : []
  const parts = list.map(s => [invokerText(s.invoker), s.sourceFunctionName, baseOf(s.sourceURL)].filter(Boolean).join(' '))
  return parts.length ? `（腳本 ${parts.join('；')}）` : ''
}

const attributionText = entry => {
  const a = Array.isArray(entry.attribution) ? entry.attribution[0] : null
  return a?.containerType && a.containerType !== 'window' ? `（來源 ${a.containerType}）` : ''
}

export function observeLongWork({ Observer, say, record, guard }) {
  if (typeof Observer !== 'function') { say('這個環境沒有長任務記錄功能，只記放手換頁與各步驟的時間'); return 0 }
  const supported = Array.isArray(Observer.supportedEntryTypes) ? Observer.supportedEntryTypes : null
  let started = 0
  for (const { type, name } of TYPES) {
    if (supported && !supported.includes(type)) { say(`這個環境不支援${name}記錄`); continue }
    try {
      const watcher = new Observer(list => guard(() => {
        for (const entry of list.getEntries()) record(name, entry.startTime, entry.duration, type === 'longtask' ? attributionText(entry) : scriptsText(entry))
      }))
      watcher.observe({ type, buffered: false })
      started++
    } catch (e) { say(`${name}記錄啟動失敗：${e?.message ?? e}`) }
  }
  return started
}
