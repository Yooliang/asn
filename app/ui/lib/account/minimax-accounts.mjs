const row = a => ({ email: String(a?.email ?? ''), current: a?.current === true })

export const minimaxView = (v = null) => ({
  on: v?.on === true,
  needsEmail: v?.needs_email === true,
  renewing: v?.renewing === true,
  saved: (Array.isArray(v?.saved) ? v.saved : []).map(row).filter(a => a.email),
  msg: '',
  failed: false,
})
