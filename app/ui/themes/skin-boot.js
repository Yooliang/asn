(function () {
  var pick = function (v) { return v === 'modern' || v === 'line' ? v : 'aero' }
  var BACKDROP = { aero: '#c3def6', modern: '#f6f5f2', line: '#f4f6f9' }
  var paint = function (s) {
    try {
      if (document.documentElement.classList.contains('toast-page')) return
      window.__TAURI__.webviewWindow.getCurrentWebviewWindow().setBackgroundColor(BACKDROP[s]).catch(function () {})
    } catch (e) {}
  }
  var set = function (v) {
    var s = pick(v)
    document.documentElement.setAttribute('data-skin', s)
    var link = document.getElementById('skin-aero-css')
    if (link) link.media = s === 'aero' ? 'all' : 'not all'
    paint(s)
  }
  var s = 'aero'
  try { s = localStorage.getItem('asnSkin') } catch (e) {}
  set(s)
  window.addEventListener('storage', function (e) { if (e.key === 'asnSkin') set(e.newValue) })
  try { var ev = window.__TAURI__ && window.__TAURI__.event; if (ev && ev.listen) ev.listen('asn:skin', function (e) { set(e && e.payload) }) } catch (e) {}
})()
