// 密碼請求確認窗：內容由 Rust 端（askpass_info）給；按確定把輸入交給 Rust 端（askpass_answer）後立刻清空輸入欄。
// 輸入的字只存在這個畫面的 secret 變數：不寫進瀏覽器儲存、不放網址、不印出來、不碰剪貼簿。
import { followPageLang } from '../../lib/settings/lang-pref.mjs'
import { t } from '../../lib/i18n/t.mjs'
import { blockContextMenu } from '../../lib/core/nomenu.mjs'
import { askpassApi } from '../../lib/core/tauri.mjs'
import { viewModel, countdownText, parseId } from '../../lib/notice/askpass-dialog.mjs'
import { installUiLog } from '../../lib/core/ui-log.mjs'
import { UI_KIT } from '../../lib/core/ui-kit.mjs'
// 這個視窗的 [ASN] 記錄也寫進 ui.log（#2106 ⑥），行裡帶視窗名
installUiLog({ source: 'askpass' })
followPageLang()

const { createApp, ref, computed, onMounted, onBeforeUnmount, nextTick } = Vue
const id = parseId(location.search)

const app = createApp({
  setup() {
    const vm = ref(null)
    const err = ref('')
    const secret = ref('')
    const done = ref(false)
    const box = ref(null)
    const sec = ref(0)
    let timer = 0
    const left = computed(() => countdownText(sec.value))

    const finish = async value => {
      if (done.value || id === null) return
      done.value = true
      const payload = value === null ? null : value
      secret.value = ''
      if (box.value) box.value.value = ''
      try { await askpassApi.answer(id, payload) } catch { /* 已逾時或已取消：視窗會被關掉 */ }
    }
    const ok = () => finish(vm.value?.kind === 'secret' ? secret.value : '')
    const cancel = () => finish(null)

    onMounted(async () => {
      if (id === null) { err.value = t('askpass.bad_address'); return }
      try {
        vm.value = viewModel(await askpassApi.info(id))
      } catch (e) { err.value = t('askpass.ended'); return }
      sec.value = vm.value.secondsLeft
      timer = setInterval(() => { if (sec.value > 0) sec.value -= 1 }, 1000)
      await nextTick()
      box.value?.focus()
    })
    onBeforeUnmount(() => { clearInterval(timer); secret.value = '' })
    document.addEventListener('keydown', e => { if (e.key === 'Escape') cancel() })
    return { t, vm, err, secret, done, box, left, ok, cancel }
  },
})
for (const [name, comp] of Object.entries(UI_KIT)) app.component(name, comp)
app.mount('#app')
blockContextMenu(document)
