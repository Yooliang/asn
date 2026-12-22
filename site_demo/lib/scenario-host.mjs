export const scenarioHost = (host, supported, unsupported) => {
  const allowed = new Set(supported)
  return {
    ...host,
    kind: 'web',
    available: true,
    hasEvent: true,
    window: null,
    invoke: async (cmd, args) => {
      if (!allowed.has(cmd)) throw unsupported()
      return host.invoke(cmd, args)
    },
  }
}
