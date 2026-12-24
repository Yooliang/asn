(function () {
  var KEY = 'asnLang'
  var LOAD_FAILED_EN = "This page didn't load. Please reopen ASN."
  var original = null
  var resolve = function (choice, system) {
    if (choice === 'zh-Hant' || choice === 'en') return choice
    return typeof system === 'string' && /^zh/i.test(system) ? 'zh-Hant' : 'en'
  }
  var saved = function () {
    try {
      var v = localStorage.getItem(KEY)
      if (v !== null) return v
      for (var i = 0; i < localStorage.length; i++) if (/^asn/.test(localStorage.key(i))) return 'zh-Hant'
      localStorage.setItem(KEY, 'system')
      return 'system'
    } catch (e) { return 'zh-Hant' }
  }
  var root = document.documentElement
  var rescue = function () {
    var el = document.querySelector('.boot-fail')
    if (!el) return
    if (original === null) original = el.textContent
    el.textContent = root.lang === 'en' ? LOAD_FAILED_EN : original
  }
  var set = function (choice) {
    root.lang = resolve(choice, navigator.language)
    rescue()
  }
  set(saved())
  document.addEventListener('readystatechange', rescue)
  window.addEventListener('languagechange', function () { set(saved()) })
  window.addEventListener('storage', function (e) { if (e.key === KEY) set(e.newValue === null ? saved() : e.newValue) })
  try { var ev = window.__TAURI__ && window.__TAURI__.event; if (ev && ev.listen) ev.listen('asn:lang', function (e) { set(e && e.payload) }) } catch (e) { console.warn('[ASN] 換語言的通知沒接上', e) }
})()
