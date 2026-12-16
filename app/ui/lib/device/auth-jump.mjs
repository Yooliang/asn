let store = null

export const authWant = () => (store ??= globalThis.Vue.reactive({ target: '' }))

export function takeAuthWant(want, key, shown) {
  if (!shown || !want.target || want.target !== key) return false
  want.target = ''
  return true
}
