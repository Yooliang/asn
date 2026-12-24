const ASK_WAIT_MS = 20_000

export const mineViewVia = ({ api, hub, emit, wait = ASK_WAIT_MS }) => api && {
  ...api,
  available: async node => {
    let off = () => {}, timer = null
    const answer = new Promise(resolve => {
      off = hub.subscribe('asn:mine-view', r => { if (r?.node === node) resolve(r.ok) })
      timer = setTimeout(() => resolve(null), wait)
    })
    try {
      await hub.readyFor(['asn:mine-view'])
      emit('asn:cmd', { op: 'mine-view', node })
      return await answer
    } finally { clearTimeout(timer); off() }
  },
}

export const piModelsOf = launchers => Object.fromEntries(Object.entries(launchers).flatMap(([node, l]) => (Array.isArray(l?.pi_models) && l.pi_models.length ? [[node, l.pi_models]] : [])))

export const splitPane = ({ id, remoteView, hub, emit, snap, bar, computed }) => ({
  remoteViewApi: mineViewVia({ api: remoteView, hub, emit }),
  piModelsFor: node => { const list = snap()?.piModels?.[node]; return list ? async () => list : null },
  handover: computed(() => (bar()?.canHandover ? () => bar().startHandover() : null)),
  handoverBusy: computed(() => !!bar()?.opRun?.handing?.[id]),
})
