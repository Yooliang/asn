(function () {
  var pick = function (v) { return v === 'modern' || v === 'line' ? v : 'aero' }
  var set = function (v) {
    var s = pick(v)
    document.documentElement.setAttribute('data-skin', s)
    var link = document.getElementById('skin-aero-css')
    if (link) link.media = s === 'aero' ? 'all' : 'not all'
  }
  var s = 'aero'
  try { s = localStorage.getItem('asnSkin') } catch (e) {}
  set(s)
  window.addEventListener('storage', function (e) { if (e.key === 'asnSkin') set(e.newValue) })
  try { var ev = window.__TAURI__ && window.__TAURI__.event; if (ev && ev.listen) ev.listen('asn:skin', function (e) { set(e && e.payload) }) } catch (e) {}
})()
