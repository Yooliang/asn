// 文字規則表（ui-parts-shells）：被搜的字原樣搬自原測試檔，from＝原測試檔:行號；欄位與判斷方式見 ../../text-rules.test.mjs、../engine.mjs
export default {
  'relay/asn/ui/parts/cloud-panel.mjs': [
    { op: 'match', pat: /components: \{ AsnButton, AsnActions \}/, why: '#2105 三個元件都有註冊共用元件（否則共用按鈕畫不出來）', from: 'panels-kit-guard.test.mjs:41', msg: '共用元件自己註冊按鈕與動作列', lf: true },
  ],
  'relay/asn/ui/parts/device-detail.mjs': [
    { op: 'notMatch', pat: /asn-device-(detail|replace)["' ]*class|class="asn-device/, why: '元件只畫與發事件：沒有 invoke、儲存、剪貼簿、v-html、行內樣式；不新增 class；不 import caps、生物辨識、QR', from: 'device-detail.test.mjs:418', msg: '根元素不加新 class（沒有 CSS 要配）', lf: true },
    { op: 'match', pat: /:disabled="!curCanRemove" @click="\$emit\('remove-ask'\)"/, why: '#1829 手機與電腦共用同一份：元件、文字、資料都從 device-identity／同一條資料路徑來', from: 'device-identity.test.mjs:123', msg: '手機的移除在線時也變灰（兩個版面都是元件裡同一個 curCanRemove）', lf: true },
    { op: 'match', pat: /<button type="button" class="m-dv-refresh" v-if="curCanShowBack" @click="\$emit\('show-back'\)">\{\{ DEVICE_TEXT\.showBack \}\}/, why: '#1829 動作區沒有拿掉原有功能；「永久移除」兩邊同一種外框紅字', from: 'device-identity.test.mjs:134', lf: true },
    { op: 'match', pat: /class="m-dv-refresh m-dv-danger" v-if="!dev\.self" :disabled="!curCanRemove" @click="\$emit\('remove-ask'\)">\{\{ DEVICE_TEXT\.remove \}\}/, why: '#1829 動作區沒有拿掉原有功能；「永久移除」兩邊同一種外框紅字', from: 'device-identity.test.mjs:135', lf: true },
    { op: 'match', pat: /<asn-button state="danger" v-if="!askRemove"/, why: '#1829 動作區沒有拿掉原有功能；「永久移除」兩邊同一種外框紅字', from: 'device-identity.test.mjs:137', lf: true },
    { op: 'match', pat: /<template v-if="dev\.phone \|\| known\.loginOk">\s*<label class="chk"><input type="checkbox" :checked="known\.loginOk"/, why: '「允許替這台登入」：是手機、或已經勾過（不論是不是手機）都要顯示，勾過的一定取消得掉', from: 'device-known.test.mjs:33' },
    { op: 'match', pat: /act\('known-login-ok', \{ node: known\.id, on: \$event\.target\.checked \}\); \$event\.target\.checked = known\.loginOk"/, why: '詳情的勾選框：送出後把勾選狀態還原成目前的值（按「先不要」不殘留打勾，#1367）', from: 'device-known.test.mjs:74' },
    { op: 'notMatch', pat: /known-input-no-ask|inputNoAsk/, why: '詳情的勾選框：送出後把勾選狀態還原成目前的值（按「先不要」不殘留打勾，#1367）', from: 'device-known.test.mjs:75', msg: '打字不再問本人（#1745），那顆勾選框已經拿掉' },
    { op: 'notMatch', pat: /act\('known-login-ok', \{[^}]*\}\)"/, why: '詳情的勾選框：送出後把勾選狀態還原成目前的值（按「先不要」不殘留打勾，#1367）', from: 'device-known.test.mjs:76', msg: '每一顆允許登入的勾選框都要還原' },
    { op: 'match', pat: /act\('known-login-ok', \{ node: known\.id, on: \$event\.target\.checked \}\)/, why: '設定頁：勾選框在手機的詳情頁，送 known-login-ok（手機才能勾；已經勾過的不論哪一台都看得到、取消得掉）', from: 'device-login-ok.test.mjs:31' },
    { op: 'match', pat: /<template v-if="dev\.phone \|\| known\.loginOk">\s*<label class="chk"><input type="checkbox" :checked="known\.loginOk"/, why: '設定頁：勾選框在手機的詳情頁，送 known-login-ok（手機才能勾；已經勾過的不論哪一台都看得到、取消得掉）', from: 'device-login-ok.test.mjs:32' },
    { op: 'match', pat: /act\('known-login-ok', \{ node: known\.id, on: \$event\.target\.checked \}\); \$event\.target\.checked = known\.loginOk"/, why: '設定頁：按了勾選框先放回目前存的狀態，確認框按「先不要」後不會留著打勾（要按允許、重讀後才打勾）', from: 'device-login-ok.test.mjs:37' },
    { op: 'match', pat: /<h3 class="set-h">\{\{ IDENTITY_TEXT.title \}\}<\/h3>/, why: '詳情的卡片標題用「這台是哪一台」，不跟「這台」標籤混淆', from: 'device-tabs.test.mjs:87', lf: true },
    { op: 'notMatch', pat: /<h3 class="set-h">這台設備<\/h3>/, why: '詳情的卡片標題用「這台是哪一台」，不跟「這台」標籤混淆', from: 'device-tabs.test.mjs:88', lf: true },
    { op: 'match', pat: /<asn-button state="danger" v-if="!askRemove" :disabled="!curCanRemove" @click="\$emit\('remove-ask'\)">/, why: '危險鈕：永久移除用共用按鈕的危險狀態', from: 'device-tabs.test.mjs:101', lf: true },
    { op: 'match', pat: /const curCanRemove = computed\(\(\) => canRemoveRow\(props\.dev\)\)/, why: '危險鈕：永久移除用共用按鈕的危險狀態', from: 'device-tabs.test.mjs:102', lf: true },
  ],
  'relay/asn/ui/parts/device-list.mjs': [
    { op: 'notMatch', pat: /asn-device-(list|row)["' ]*class|class="asn-device/, why: '元件只畫與發事件：沒有 invoke、儲存、剪貼簿、v-html、行內樣式 px；沒有寫死的 CSS；不新增 class', from: 'device-list.test.mjs:255', msg: '根元素不加新 class（沒有 CSS 要配）', lf: true },
    { op: 'match', pat: /v-if="removed\.count"/, why: 'm.html：設備列只有一顆「詳情」（沒有上移、下移、帳號）；有認得紀錄的電腦標指紋圖示', from: 'mobile-known-peers.test.mjs:252', lf: true },
  ],
  'relay/asn/ui/parts/known-peers.mjs': [
    { op: 'match', pat: /<asn-button state="danger" class="dv-reaccept"[^>]*@click="\$emit\('ask'\)">\{\{ reaccept \}\}/, why: '電腦：按「重新認這台」先問，確認句寫明會發生什麼；確認才送 known-forget（行為同原本的忘記），取消不送', from: 'device-detail-1860c.test.mjs:131', msg: '危險鈕', lf: true },
    { op: 'match', pat: /<asn-dialog :title="box\.title"/, why: '電腦：按「重新認這台」先問，確認句寫明會發生什麼；確認才送 known-forget（行為同原本的忘記），取消不送', from: 'device-detail-1860c.test.mjs:133', lf: true },
    { op: 'match', pat: /<div class="m-dv-block" role="alert" v-else>/, why: '手機：被擋下才出提示與「重新認這台」（原位確認，確認才走原本的忘記）；沒有常駐的「忘記這台」', from: 'device-detail-1860c.test.mjs:153', lf: true },
    { op: 'match', pat: /<asn-dialog :title="box\.title" initial-focus="\.forget-cancel" @close="\$emit\('no'\)">/, why: '畫面接線：「忘記」與「重新認這台」都先問；確認框預設焦點在取消', from: 'forget-confirm.test.mjs:48', lf: true },
    { op: 'match', pat: /<asn-button class="forget-cancel" @click="\$emit\('no'\)">\{\{ cancel \}\}/, why: '畫面接線：「忘記」與「重新認這台」都先問；確認框預設焦點在取消', from: 'forget-confirm.test.mjs:49', lf: true },
    { op: 'match', pat: /\$emit\('yes'\)">\{\{ box\.yes \}\}/, why: '畫面接線：「忘記」與「重新認這台」都先問；確認框預設焦點在取消', from: 'forget-confirm.test.mjs:50', msg: '確認鈕的字跟著問的是哪一種', lf: true },
  ],
  'relay/asn/ui/parts/notify-panel.mjs': [
    { op: 'match', pat: /<template v-if="pushItem && push\.show">\s*<label class="m-check asn-notify-push"><input type="checkbox" :checked="push\.checked" @change="\$emit\('push', \$event\.target\.checked\)"> \{\{ pushItem\.label \}\}<\/label>/, why: '設定頁（PR④）：開關接到 prefs.push 與同步；預設開；沒有 Firebase 整列不顯示', from: 'android-push.test.mjs:162', lf: true },
    { op: 'match', pat: /v-if="push\.denied"/, why: '設定頁（PR④）：開關接到 prefs.push 與同步；預設開；沒有 Firebase 整列不顯示', from: 'android-push.test.mjs:163', lf: true },
    { op: 'match', pat: /label: PUSH_TEXT\.label/, why: '設定頁（PR④）：開關接到 prefs.push 與同步；預設開；沒有 Firebase 整列不顯示', from: 'android-push.test.mjs:164', msg: '開關的字以 PUSH_TEXT.label 為準', lf: true },
  ],
  'relay/asn/ui/parts/parts.css': [
    { op: 'notMatch', pat: /\.asn-note\s*\{/, why: '#2425 AsnNote 只有一份：F2 轉出的就是共用元件，parts.css 沒有自己的 .asn-note 規則', from: 'parts-u1.test.mjs:105', lf: true },
  ],
  'relay/asn/ui/parts/profile-panel.mjs': [
    { op: 'notMatch', pat: /import[^\n]*(tauri|login-panel)\.mjs|invoke\(|authApi/, why: '殼的模板不再自己畫「個人」頁：電腦沒有 av-set／np-set，手機沒有 m-card-av／m-logout／換大頭貼；字只在元件裡', from: 'profile-panel.test.mjs:304', lf: true },
  ],
  'relay/asn/ui/parts/update-panel.mjs': [
    { op: 'match', pat: /PLAY_BUTTON_LABEL/, why: '畫面接線：更新頁、設定列、分頁紅點', from: 'play-update.test.mjs:64' },
    { op: 'match', pat: /:checked="autoCheck" @change="\$emit\('toggle', \$event\.target\.checked\)" aria-label="自動檢查更新"/, why: '接線：設定頁開關與立即檢查、存檔欄位、--shot 不檢查、Rust 指令註冊', from: 'update.test.mjs:120' },
    { op: 'match', pat: /@click="\$emit\('check'\)"[^>]*>立即檢查</, why: '接線：設定頁開關與立即檢查、存檔欄位、--shot 不檢查、Rust 指令註冊', from: 'update.test.mjs:121' },
  ],
}
