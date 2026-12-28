const isIos = nav => /iPhone|iPad|iPod/.test(nav?.userAgent ?? '') || (nav?.platform === 'MacIntel' && nav.maxTouchPoints > 1)

export function stopIosFocusZoom(screen = globalThis.document, nav = globalThis.navigator) {
  const meta = isIos(nav) ? screen?.querySelector?.('meta[name="viewport"]') : null
  const content = meta?.getAttribute('content')
  if (!content || content.includes('maximum-scale')) return
  meta.setAttribute('content', `${content},maximum-scale=1`)
}
