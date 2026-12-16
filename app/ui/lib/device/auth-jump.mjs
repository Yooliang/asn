let store = null

export const authWant = () => (store ??= globalThis.Vue.reactive({ wantedDevice: '' }))

export function takeAuthWant(want, deviceKey, authShown) {
  if (!want.wantedDevice || want.wantedDevice !== deviceKey) return false
  want.wantedDevice = ''
  return authShown
}

export function createPanelAim() {
  let pending = ''
  return {
    keep(kind, node) { if (kind === 'setting') pending = node || '' },
    take(kind) {
      if (kind !== 'setting' || !pending) return undefined
      const node = pending
      pending = ''
      return node
    },
  }
}
