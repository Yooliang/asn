export function createWideKeyLeave({ watch, leave, st, nav, hold, isWide }) {
  let release = null
  const armed = () => isWide() && leave.needs()
  const disarm = () => { release?.(); release = null }
  const arm = () => { release = hold(() => { disarm(); leave.ask(leave.dropKey) }) }
  watch(() => [armed(), st.open, nav.sheet], ([on, asking, sheet]) => {
    if (!on) disarm()
    else if (!asking && !sheet && !release) arm()
  })
  return again => {
    if (!armed()) return false
    leave.ask(() => { leave.setKey(false); again() })
    return true
  }
}
