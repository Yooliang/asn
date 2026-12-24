import { AsnExplorePreview } from './preview-page.mjs'

const PHONE_CSS = ['narrow-phone-css', 'narrow-phone-page-css']
const SKINS = ['aero', 'modern', 'line']
const show = globalThis.Vue.reactive({ doc: null, at: Date.now(), platform: 'desktop' })

function wear({ skin, platform }) {
  const name = SKINS.includes(skin) ? skin : 'aero'
  document.documentElement.setAttribute('data-skin', name)
  document.getElementById('skin-aero-css').media = name === 'aero' ? 'all' : 'not all'
  for (const id of PHONE_CSS) document.getElementById(id).media = platform === 'phone' ? 'all' : 'not all'
}

window.addEventListener('message', e => {
  if (e.origin !== location.origin || e.source !== window.parent || e.data?.kind !== 'asn-explore-preview') return
  wear(e.data)
  Object.assign(show, { doc: e.data.doc ?? null, at: e.data.at, platform: e.data.platform })
})

const tell = data => window.parent.postMessage({ kind: 'asn-explore-preview', ...data }, location.origin)
const openLink = url => window.open(url, '_blank', 'noopener,noreferrer')
const { createApp, h } = globalThis.Vue
createApp({ render: () => h(AsnExplorePreview, { show, openLink, onWhy: why => tell({ why }) }) }).mount('#app')
tell({ ready: true })
