export const refusedName = (cmd, args) => {
  const action = cmd === 'relay_group' && typeof args?.action === 'string' && /^[a-z_]{1,40}$/.test(args.action) ? args.action : ''
  return action ? `${cmd}:${action}` : String(cmd)
}

export const readRefusals = (storage, key) => {
  try {
    const all = JSON.parse(storage.getItem(key) ?? '{}')
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {}
  } catch {
    return {}
  }
}

export const recordRefusal = (storage, key, cmd, args) => {
  const all = readRefusals(storage, key)
  const name = refusedName(cmd, args)
  all[name] = (Number.isInteger(all[name]) ? all[name] : 0) + 1
  storage.setItem(key, JSON.stringify(all))
}

export const clearRefusals = (storage, key) => storage.removeItem(key)

export const scenarioHost = (host, supported, unsupported, onRefuse = null) => {
  const allowed = new Set(supported)
  return {
    ...host,
    kind: 'web',
    available: true,
    hasEvent: true,
    window: null,
    invoke: async (cmd, args) => {
      if (!allowed.has(cmd)) {
        try { onRefuse?.(cmd, args) } catch (e) { console.warn(`[預覽] 記錄被拒指令失敗：${e.message}`) }
        throw unsupported()
      }
      return host.invoke(cmd, args)
    },
  }
}
