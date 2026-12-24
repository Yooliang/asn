(function () {
  var KEY = 'asnLang'
  var FAIL_EN = 'ASN couldn’t load this screen. Reopen ASN'
  var failOwn = null
  var root = document.documentElement
  var known = function (v) { return v === 'system' || v === 'zh-Hant' || v === 'en' }
  var resolve = function (choice) {
    if (choice === 'zh-Hant' || choice === 'en') return choice
    var system = window.navigator && window.navigator.language
    return typeof system === 'string' && /^zh/i.test(system) ? 'zh-Hant' : 'en'
  }
  var first = function () {
    var used = false
    for (var i = 0; i < localStorage.length; i++) if (/^asn/.test(localStorage.key(i))) used = true
    return used ? 'zh-Hant' : 'system'
  }
  var words = function () {
    var box = document.querySelector('.boot-fail')
    if (!box) return
    if (failOwn === null) failOwn = box.textContent
    box.textContent = root.lang === 'en' ? FAIL_EN : failOwn
  }
  var set = function (choice) {
    root.lang = resolve(choice)
    words()
  }
  var choice = 'zh-Hant'
  try {
    choice = localStorage.getItem(KEY)
    if (!known(choice)) { choice = first(); localStorage.setItem(KEY, choice) }
  } catch (e) { console.warn('[ASN] 語言讀不到，先跟隨系統：', e); choice = known(choice) ? choice : 'system' }
  var change = function (v) { if (known(v)) { choice = v; set(v) } }
  set(choice)
  document.addEventListener('DOMContentLoaded', words)
  window.addEventListener('languagechange', function () { set(choice) })
  window.addEventListener('storage', function (e) { if (e.key === KEY) change(e.newValue) })
  try { var ev = window.__TAURI__ && window.__TAURI__.event; if (ev && ev.listen) ev.listen('asn:lang', function (e) { change(e && e.payload) }) } catch (e) { console.warn('[ASN] 換語言的事件聽不到：', e) }
})()
