import { t } from '../i18n/t.mjs'
import { isConnectFailed } from '../notice/plain-errors.mjs'
import { createViewChannel, createWebRemoteViews, startErrorText } from './web-view-session.mjs'
import { newDeviceKey, publicB64, viewCryptoWorks } from './web-view-crypto.mjs'
import { loginOfToken } from './web-session.mjs'
import { signedOutError } from './web-backend.mjs'

export function createWebView({ backend, session, base, anon, emit, works = viewCryptoWorks, newKey = newDeviceKey, openChannel = o => createViewChannel({ base, anon, ...o }), log = console.warn, win = globalThis, viewDeps = {} }) {
  let login = { key: null, node: '' }
  const views = createWebRemoteViews({
    api: (action, body) => backend.call(action, { body }),
    signKey: async () => (await login.key).privateKey,
    meNode: () => login.node,
    openChannel,
    emit: (name, payload) => { void emit(name, payload) },
    log,
    ...viewDeps,
  })
  let who = loginOfToken(session.token())
  session.onChange(signedIn => {
    const next = loginOfToken(session.token())
    if (signedIn && next === who) return
    who = next
    login = { key: null, node: '' }
    views.endAll('web_ended')
  })
  win.addEventListener?.('pagehide', () => {
    for (const id of views.endAll('viewer_ended')) {
      backend.ping('term_view_report', { body: { id, state: 'ended' }, keepalive: true }).catch(e => log('[ASN]', `web view leave not reported: ${String(e?.message ?? e)}`))
    }
  })
  let checked = null
  const available = () => (checked ??= works())
  const plain = e => {
    log('[ASN]', `web view not ready: ${String(e?.message ?? e)}`)
    if (e?.message === 'unsupported') return new Error(t('view_start.unsupported'))
    return typeof e?.code === 'string' || isConnectFailed(String(e?.message ?? '')) ? e : new Error(startErrorText(e?.backendCode))
  }
  async function ready() {
    const mine = login
    const still = () => { if (mine !== login || !session.signedIn()) throw signedOutError() }
    still()
    try {
      if (!mine.node) {
        const node = (await backend.call('whoami'))?.node
        still()
        if (typeof node !== 'string' || !node) throw new Error('whoami has no node')
        mine.node = node
      }
      mine.key ??= newKey()
      const key = await mine.key.catch(e => { mine.key = null; throw e })
      await backend.call('web_key_publish', { body: { sign_pub: await publicB64(key.publicKey) } })
      still()
    } catch (e) { throw plain(e) }
  }
  return {
    available,
    async start(toNode, partner, machine, scope) {
      await ready()
      return views.start(toNode, partner, machine, scope)
    },
    send: views.send,
    pause: views.pause,
    stop: views.stop,
  }
}

export const webMineView = ({ api, seen }) => ({
  ...api,
  seen,
  available: async node => seen(node) && api.available(node),
  blockedWhy: async node => (seen(node) && await api.available(node) === false ? t('view_start.unsupported') : ''),
})
