(function () {
  var root = document.documentElement
  if (!Object.hasOwn) root.setAttribute('data-too-old', '')
  var waiting = function () {
    var app = document.getElementById('app')
    return !app || app.hasAttribute('v-cloak')
  }
  window.addEventListener('error', function (e) {
    var tag = e.target
    if (tag && tag.tagName === 'SCRIPT' && tag.src.indexOf(document.location.origin + '/') === 0 && waiting()) root.setAttribute('data-boot-failed', '')
  }, true)
  document.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'boot-retry') document.location.reload()
  })
})()
