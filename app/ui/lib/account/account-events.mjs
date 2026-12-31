
export const watchAccountEvents = (hub, accounts) => {
  const offs = [
    hub.subscribe('claude-mod-status', p => { accounts.state.mod = p ?? null }),
    hub.subscribe('claude-account-auto', p => void accounts.onAuto(p)),
    hub.subscribe('grok-account-auto', p => void accounts.onAuto(p)),
    hub.subscribe('codex-account-auto', p => void accounts.onAuto(p)),
    hub.subscribe('acct-incoming', () => void accounts.readIncoming()),
  ]
  return () => { for (const off of offs) off() }
}
