export const pageScreen = Object.freeze({
  visible: () => document.visibilityState === 'visible',
  onVisibility: fn => { document.addEventListener('visibilitychange', fn); return () => document.removeEventListener('visibilitychange', fn) },
  onBlur: fn => window.addEventListener('blur', fn),
  onFocus: fn => { window.addEventListener('focus', fn); return () => window.removeEventListener('focus', fn) },
  covered: () => !!document.querySelector('.dlg-back, .m-ops'),
})

export const pageNetwork = Object.freeze({
  online: () => navigator.onLine !== false,
  onOnline: fn => { window.addEventListener('online', fn); return () => window.removeEventListener('online', fn) },
  onOffline: fn => window.addEventListener('offline', fn),
})

export function windowScreen(base, shown) {
  let on = true, warned = false
  const subs = []
  return Object.freeze({
    ...base,
    visible: () => on && base.visible(),
    onVisibility: fn => {
      subs.push(fn)
      const off = base.onVisibility(fn)
      return () => { const i = subs.indexOf(fn); if (i >= 0) subs.splice(i, 1); if (typeof off === 'function') off() }
    },
    refresh: async () => {
      let next
      try { next = (await shown()) !== false } catch (e) {
        if (!warned) console.warn(`[ASN] 問不到視窗看不看得到：${e?.message ?? e}`)
        warned = true
        return
      }
      if (next === on) return
      on = next
      for (const fn of subs) fn()
    },
  })
}
