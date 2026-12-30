import { inviteCodeFromPage, noAppHere, openLink, webLink } from './invite-code.js'

export function showInvite(doc, loc, nav, win) {
  const $ = id => doc.getElementById(id)
  const { kind, code } = inviteCodeFromPage(`${loc.pathname}${loc.search ?? ''}${loc.hash ?? ''}`)
  if (kind !== 'code') { $('bad').hidden = false; $('steps').hidden = true; return }
  $('code').textContent = code
  $('code-row').hidden = false
  if (noAppHere(nav.userAgent)) {
    $('steps').hidden = true
    $('no-app').hidden = false
  } else {
    const open = $('open')
    open.href = openLink(code, nav.userAgent)
    open.hidden = false
  }
  const web = $('web')
  if (web) { web.href = webLink(code); web.hidden = false }
  const copy = $('copy')
  copy.hidden = false
  copy.addEventListener('click', () => {
    const done = () => { copy.textContent = '已複製' }
    const ask = () => win.prompt('請自己複製邀請碼', code)
    if (nav.clipboard && nav.clipboard.writeText) nav.clipboard.writeText(code).then(done, ask)
    else ask()
  })
}

if (typeof document !== 'undefined') showInvite(document, location, navigator, window)
