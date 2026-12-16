export function splitMachines(body) {
  const launchers = {}
  const machines = {}
  for (const m of Array.isArray(body?.machines) ? body.machines : []) {
    if (!m?.node) continue
    if (m.launcher) launchers[m.node] = m.launcher
    machines[m.node] = { platform: m.platform ?? null, launch_closed_reason: m.launch_closed_reason ?? null, caps: m.caps ?? null }
  }
  return { launchers, machines }
}
