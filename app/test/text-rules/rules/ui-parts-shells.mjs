// 文字規則表（ui-parts-shells）：被搜的字原樣搬自原測試檔，from＝原測試檔:行號；欄位與判斷方式見 ../../text-rules.test.mjs、../engine.mjs
export default {
  'app/ui/parts/term-dialogs.mjs': [
    { op: 'has', pat: ':disabled="!st.selected || st.busy" @click="$emit(\'confirm\')"', why: '接線：term_answer 只在 termConfirm 裡呼叫一次；termConfirm 只有「送出」按鈕觸發，且要先選了選項', from: 'term-panel.test.mjs:134', msg: '沒選選項、或送出中，按鈕是停用的', lf: true },
    { op: 'has', pat: 'class="term-held" v-if="r.held"', why: '卡太久的提示：只有狀態與時間，不帶終端畫面文字；接線在輪詢更新裡', from: 'term-panel.test.mjs:267', lf: true },
    { op: 'has', pat: 'aria-label="要送進終端的文字"', why: '接線：term_send 只在 termSendConfirm 裡呼叫一次；只有「確認送出」按鈕觸發；「送出」只跳確認框，不送', from: 'term-panel.test.mjs:238', lf: true },
  ],
  'app/ui/parts/setting-home.mjs': [
    { op: 'match', pat: /<line-icon class="m-row-lic" :name="r\.lic" :size="24">/, why: '第四格圖示：畫面接線，分頁列用 tabIconOf、設定清單用 r.lic，樣式沿用前三格的 m-tab-ic', from: 'line-icons.test.mjs:150', lf: true },
    { op: 'match', pat: /class="m-dv-seg"[^>]*role="tablist"/, why: '接線與樣板守門：openSetting 兩列都進同一頁並帶分頁、帳號分頁的切換走現有流程、設備列有狀態行', from: 'mobile-split-page.test.mjs:81', lf: true },
    { op: 'match', pat: /v-for="t in ACCT_TABS"/, why: '接線與樣板守門：openSetting 兩列都進同一頁並帶分頁、帳號分頁的切換走現有流程、設備列有狀態行', from: 'mobile-split-page.test.mjs:82', lf: true },
    { op: 'match', pat: /hasDot\(r\.key\)/, why: '畫面接線：更新頁、設定列、分頁紅點', from: 'play-update.test.mjs:66' },
  ],
  // 帳號卡共用元件（#2698）：電腦設定頁與手機帳號頁原本各寫一份的設備列按鈕與文字守門，搬到這一份之後路徑改成這裡（被搜的字沒動）
  'app/ui/parts/account-card.mjs': [
    { op: 'match', pat: /b\.look === 'switch'/, why: '#2111 電腦與手機一致：手機也走同一個設備列函式、同一份文字、同一個鈕樣式欄位，沒有自己的「離線」判斷', from: 'account-card-2111f.test.mjs:147', lf: true },
    { op: 'match', pat: /\{\{ DEVICE_ROW_TEXT\[b\.state\] \}\}/, why: '#2111 電腦與手機一致：手機也走同一個設備列函式、同一份文字、同一個鈕樣式欄位，沒有自己的「離線」判斷', from: 'account-card-2111f.test.mjs:146', lf: true },
    { op: 'match', pat: /\{\{ DEVICE_ROW_TEXT\[b\.state\] \}\}/, why: '#2111 電腦與手機用同一個判斷函式、同一份文字：同一份輸入電腦畫面與共用函式的結果一致', from: 'device-rows-2111.test.mjs:121', lf: true },
    { op: 'match', pat: /\{\{ DEVICE_ROW_TEXT\[b\.state\] \}\}/, why: '#2111 電腦與手機用同一個判斷函式、同一份文字：同一份輸入電腦畫面與共用函式的結果一致', from: 'device-rows-2111.test.mjs:122', lf: true },
    { op: 'match', pat: /\{\{ DEVICE_ROW_TEXT\[b\.state\] \}\}/, why: '接線與樣板守門：openSetting 兩列都進同一頁並帶分頁、帳號分頁的切換走現有流程、設備列有狀態行', from: 'mobile-split-page.test.mjs:93', msg: '鈕上的字和電腦同一份常數', lf: true },
    { op: 'match', pat: /class="dv-devbtn dv-relogin-btn" :state="b\.state" v-else-if="b\.state === 'relogin'"/, why: '接線：電腦版指令清單補了兩個註冊（指令本身沒改）；畫面只在 Claude 區、有入口時出現；文字是人話', from: 'relogin-flow.test.mjs:138', msg: '#1860：設備詳情沒有重新登入了，入口只在帳號頁設備列', lf: true },
    { op: 'match', pat: /<asn-button fixed class="dv-devbtn dv-relogin-btn" :state="b\.state" v-else-if="b\.state === 'relogin'"/, why: '#2105 黃色只給「重新登入」：重新登入鈕是 relogin 狀態，其他按鈕不用', from: 'settings-kit-guard.test.mjs:228', lf: true },
    { op: 'match', pat: /SUB_LAPSED_TEXT/, why: '#2111 #1646 電腦與手機一致：同一份判斷（rosterView 的 subLapsed）、同一份文字、同一組樣式；畫面層不自己判斷', from: 'sub-expired-2111.test.mjs:82', lf: true },
  ],
  // 帳號動作共用元件（#1763 C8b）：手機「安裝並登入」「登入 Codex」的確認、進度、登入顯示原本寫在 m.html，搬進這個元件後，原測試守的標記改在這裡守（被搜的字改成元件裡的寫法，意思不變）
  'app/ui/parts/account-action.mjs': [
    { op: 'match', pat: /v-else-if="stage === 'show'"[\s\S]{0,800}<button type="button" class="m-btn m-btn-big" @click="\$emit\('open'\)">/, why: '登入網址：畫面的連結只綁 fetchView 驗過的網址；Rust 交出去之前也再驗一次', from: 'mobile-device-login.test.mjs:76', lf: true },
    { op: 'match', pat: /:role="fail \? 'alert' : 'status'" :aria-live="fail \? 'assertive' : 'polite'"/, why: '失敗要醒目：結果用 role="alert"，失敗時把設備卡捲到看得見；安裝不帶 mode；進行中的說明在畫面上', from: 'mobile-setup.test.mjs:154', lf: true },
    { op: 'match', pat: /fail: computed\(\(\) => props\.alertOnFail && done\.value && !props\.ok\)/, why: '失敗要醒目：失敗＝結束了而且沒成功（要用 alert 提示的才算），和搬家前 setupSt.stage === \'done\' && !setupSt.ok 同一個條件', from: 'mobile-setup.test.mjs:154', lf: true },
    { op: 'match', pat: /<p class="m-fine" v-if="lead">\{\{ lead \}\}<\/p>/, why: '失敗要醒目：結果用 role="alert"，失敗時把設備卡捲到看得見；安裝不帶 mode；進行中的說明在畫面上', from: 'mobile-setup.test.mjs:155', lf: true },
    { op: 'match', pat: /<p class="m-err" v-if="error" role="alert">\{\{ error \}\}<\/p>/, why: '③ 開失敗：框裡顯示白話、原文進 console.info、按鈕仍在', from: 'open-login-link.test.mjs:44', lf: true },
    { op: 'match', pat: /<button type="button" class="m-btn" @click="\$emit\('yes'\)">\{\{ yes \}\}<\/button>/, why: '接線守門：先確認才送出、送出只在「確認安裝」、離開頁面就停止輪詢、手機註冊了兩個指令、文字是人話', from: 'mobile-setup.test.mjs:177', lf: true },
    { op: 'notMatch', pat: /__TAURI__|invoke\(|caps-|localStorage|fetch\(|clipboard|copy/i, why: '元件只畫與發事件：不碰 Tauri、不存、不呼叫後端，登入代碼不給複製', from: 'mobile-device-login.test.mjs:118', msg: '帳號動作元件不准碰 Tauri、儲存、後端、剪貼簿', lf: true },
  ],
  'app/ui/parts/account-dialogs.mjs': [
    { op: 'match', pat: /name="device-acct"[^>]*:disabled="a\.current \|\| a\.incomplete/, why: '畫面接線：切換按鈕在登入不完整時反灰，並寫出標籤與原因', from: 'claude-login-incomplete.test.mjs:78', msg: '遠端切換對話框的選項', lf: true },
    { op: 'has', pat: '{{ a.incompleteReason }}', why: '畫面接線：切換按鈕在登入不完整時反灰，並寫出標籤與原因', from: 'claude-login-incomplete.test.mjs:79', lf: true },
    { op: 'has', pat: '@click="$emit(\'switch\')"', why: '接線：右鍵項目打開專屬對話框，不再打開設定頁；切換走原本的 remoteSwitch', from: 'device-acct-dialog.test.mjs:53' },
    { op: 'match', pat: /a\.quotaText/, why: '接線：電腦打開「設備」或「帳號」讀一次、開著時跟 5 分鐘排程一起讀；手機用 android_acct_roster、進頁讀一次', from: 'account-roster.test.mjs:443', lf: true },
  ],
  'app/ui/parts/launch-dialogs.mjs': [
    { op: 'has', pat: 'v-if="notice.logPath" @click="$emit(\'open-log\')"', why: '#1895 list.js 用同一個函式決定路徑；框的按鈕跟路徑綁在一起', from: 'auto-resume.test.mjs:115' },
  ],
  'app/ui/parts/cloud-panel.mjs': [
    { op: 'match', pat: /components: \{ AsnButton, AsnActions \}/, why: '#2105 三個元件都有註冊共用元件（否則共用按鈕畫不出來）', from: 'panels-kit-guard.test.mjs:41', msg: '共用元件自己註冊按鈕與動作列', lf: true },
  ],
  'app/ui/parts/device-detail.mjs': [
    { op: 'notMatch', pat: /asn-device-(detail|replace)["' ]*class|class="asn-device/, why: '元件只畫與發事件：沒有 invoke、儲存、剪貼簿、v-html、行內樣式；不新增 class；不 import caps、生物辨識、QR', from: 'device-detail.test.mjs:418', msg: '根元素不加新 class（沒有 CSS 要配）', lf: true },
    { op: 'match', pat: /:disabled="!curCanRemove" @click="\$emit\('remove-ask'\)"/, why: '#1829 手機與電腦共用同一份：元件、文字、資料都從 device-identity／同一條資料路徑來', from: 'device-identity.test.mjs:123', msg: '手機的移除在線時也變灰（兩個版面都是元件裡同一個 curCanRemove）', lf: true },
    { op: 'match', pat: /<button type="button" class="m-dv-refresh" v-if="curCanShowBack" @click="\$emit\('show-back'\)">\{\{ DEVICE_TEXT\.showBack \}\}/, why: '#1829 動作區沒有拿掉原有功能；「永久移除」兩邊同一種外框紅字', from: 'device-identity.test.mjs:134', lf: true },
    { op: 'match', pat: /class="m-dv-refresh m-dv-danger" v-if="!dev\.self" :disabled="!curCanRemove" @click="\$emit\('remove-ask'\)">\{\{ DEVICE_TEXT\.remove \}\}/, why: '#1829 動作區沒有拿掉原有功能；「永久移除」兩邊同一種外框紅字', from: 'device-identity.test.mjs:135', lf: true },
    { op: 'match', pat: /<asn-button state="danger" v-if="!askRemove"/, why: '#1829 動作區沒有拿掉原有功能；「永久移除」兩邊同一種外框紅字', from: 'device-identity.test.mjs:137', lf: true },
    { op: 'match', pat: /<h3 class="set-h">\{\{ IDENTITY_TEXT.title \}\}<\/h3>/, why: '詳情的卡片標題用「這台是哪一台」，不跟「這台」標籤混淆', from: 'device-tabs.test.mjs:87', lf: true },
    { op: 'notMatch', pat: /<h3 class="set-h">這台設備<\/h3>/, why: '詳情的卡片標題用「這台是哪一台」，不跟「這台」標籤混淆', from: 'device-tabs.test.mjs:88', lf: true },
    { op: 'match', pat: /<asn-button state="danger" v-if="!askRemove" :disabled="!curCanRemove" @click="\$emit\('remove-ask'\)">/, why: '危險鈕：永久移除用共用按鈕的危險狀態', from: 'device-tabs.test.mjs:101', lf: true },
    { op: 'match', pat: /const curCanRemove = computed\(\(\) => canRemoveRow\(props\.dev\)\)/, why: '危險鈕：永久移除用共用按鈕的危險狀態', from: 'device-tabs.test.mjs:102', lf: true },
  ],
  'app/ui/parts/page-head.mjs': [
    { op: 'match', pat: /v-for="t in head\.tags"/, why: '#1707 同一份資料，手機和電腦的種類標籤都是「雲端」（同一個判斷函式，手機詳情頁頭也讀它）', from: 'device-cloud-1707.test.mjs:50', msg: '頁頭元件畫的是 acctHeadView 的標籤，手機與電腦窄版共用（#3494）' },
  ],
  'app/ui/parts/device-desk.mjs': [
    { op: 'match', pat: /<template v-if="dev\.phone \|\| known\.loginOk">\s*<label class="chk"><input type="checkbox" :checked="known\.loginOk"/, why: '「允許替這台登入」：是手機、或已經勾過（不論是不是手機）都要顯示，勾過的一定取消得掉', from: 'device-known.test.mjs:33' },
    { op: 'match', pat: /act\('known-login-ok', \{ node: known\.id, on: \$event\.target\.checked \}\); \$event\.target\.checked = known\.loginOk"/, why: '詳情的勾選框：送出後把勾選狀態還原成目前的值（按「先不要」不殘留打勾，#1367）', from: 'device-known.test.mjs:74' },
    { op: 'notMatch', pat: /known-input-no-ask|inputNoAsk/, why: '詳情的勾選框：送出後把勾選狀態還原成目前的值（按「先不要」不殘留打勾，#1367）', from: 'device-known.test.mjs:75', msg: '打字不再問本人（#1745），那顆勾選框已經拿掉' },
    { op: 'notMatch', pat: /act\('known-login-ok', \{[^}]*\}\)"/, why: '詳情的勾選框：送出後把勾選狀態還原成目前的值（按「先不要」不殘留打勾，#1367）', from: 'device-known.test.mjs:76', msg: '每一顆允許登入的勾選框都要還原' },
    { op: 'match', pat: /act\('known-login-ok', \{ node: known\.id, on: \$event\.target\.checked \}\)/, why: '設定頁：勾選框在手機的詳情頁，送 known-login-ok（手機才能勾；已經勾過的不論哪一台都看得到、取消得掉）', from: 'device-login-ok.test.mjs:31' },
    { op: 'match', pat: /<template v-if="dev\.phone \|\| known\.loginOk">\s*<label class="chk"><input type="checkbox" :checked="known\.loginOk"/, why: '設定頁：勾選框在手機的詳情頁，送 known-login-ok（手機才能勾；已經勾過的不論哪一台都看得到、取消得掉）', from: 'device-login-ok.test.mjs:32' },
    { op: 'match', pat: /act\('known-login-ok', \{ node: known\.id, on: \$event\.target\.checked \}\); \$event\.target\.checked = known\.loginOk"/, why: '設定頁：按了勾選框先放回目前存的狀態，確認框按「先不要」後不會留著打勾（要按允許、重讀後才打勾）', from: 'device-login-ok.test.mjs:37' },
  ],
  'app/ui/parts/device-list.mjs': [
    { op: 'notMatch', pat: /asn-device-(list|row)["' ]*class|class="asn-device/, why: '元件只畫與發事件：沒有 invoke、儲存、剪貼簿、v-html、行內樣式 px；沒有寫死的 CSS；不新增 class', from: 'device-list.test.mjs:255', msg: '根元素不加新 class（沒有 CSS 要配）', lf: true },
    { op: 'match', pat: /v-if="removed\.count"/, why: 'm.html：設備列只有一顆「詳情」（沒有上移、下移、帳號）；有認得紀錄的電腦標指紋圖示', from: 'mobile-known-peers.test.mjs:252', lf: true },
  ],
  'app/ui/parts/known-peers.mjs': [
    { op: 'match', pat: /<asn-button state="danger" class="dv-reaccept"[^>]*@click="\$emit\('ask'\)">\{\{ reaccept \}\}/, why: '電腦：按「重新認這台」先問，確認句寫明會發生什麼；確認才送 known-forget（行為同原本的忘記），取消不送', from: 'device-detail-1860c.test.mjs:131', msg: '危險鈕', lf: true },
    { op: 'match', pat: /<asn-dialog :title="box\.title"/, why: '電腦：按「重新認這台」先問，確認句寫明會發生什麼；確認才送 known-forget（行為同原本的忘記），取消不送', from: 'device-detail-1860c.test.mjs:133', lf: true },
    { op: 'match', pat: /<div class="m-dv-block" role="alert" v-else>/, why: '手機：被擋下才出提示與「重新認這台」（原位確認，確認才走原本的忘記）；沒有常駐的「忘記這台」', from: 'device-detail-1860c.test.mjs:153', lf: true },
    { op: 'match', pat: /<asn-dialog :title="box\.title" initial-focus="\.forget-cancel" @close="\$emit\('no'\)">/, why: '畫面接線：「忘記」與「重新認這台」都先問；確認框預設焦點在取消', from: 'forget-confirm.test.mjs:48', lf: true },
    { op: 'match', pat: /<asn-button class="forget-cancel" @click="\$emit\('no'\)">\{\{ cancel \}\}/, why: '畫面接線：「忘記」與「重新認這台」都先問；確認框預設焦點在取消', from: 'forget-confirm.test.mjs:49', lf: true },
    { op: 'match', pat: /\$emit\('yes'\)">\{\{ box\.yes \}\}/, why: '畫面接線：「忘記」與「重新認這台」都先問；確認框預設焦點在取消', from: 'forget-confirm.test.mjs:50', msg: '確認鈕的字跟著問的是哪一種', lf: true },
  ],
  'app/ui/parts/notify-panel.mjs': [
    { op: 'match', pat: /<template v-if="pushItem && push\.show">\s*<label class="m-check asn-notify-push"><input type="checkbox" :checked="push\.checked" @change="\$emit\('push', \$event\.target\.checked\)"> \{\{ pushItem\.label \}\}<\/label>/, why: '設定頁（PR④）：開關接到 prefs.push 與同步；預設開；沒有 Firebase 整列不顯示', from: 'android-push.test.mjs:162', lf: true },
    { op: 'match', pat: /v-if="push\.denied"/, why: '設定頁（PR④）：開關接到 prefs.push 與同步；預設開；沒有 Firebase 整列不顯示', from: 'android-push.test.mjs:163', lf: true },
    { op: 'match', pat: /label: PUSH_TEXT\.label/, why: '設定頁（PR④）：開關接到 prefs.push 與同步；預設開；沒有 Firebase 整列不顯示', from: 'android-push.test.mjs:164', msg: '開關的字以 PUSH_TEXT.label 為準', lf: true },
  ],
  'app/ui/parts/parts.css': [
    { op: 'notMatch', pat: /\.asn-note\s*\{/, why: '#2425 AsnNote 只有一份：F2 轉出的就是共用元件，parts.css 沒有自己的 .asn-note 規則', from: 'parts-u1.test.mjs:105', lf: true },
  ],
  'app/ui/parts/profile-panel.mjs': [
    { op: 'notMatch', pat: /import[^\n]*(tauri|login-panel)\.mjs|invoke\(|authApi/, why: '殼的模板不再自己畫「個人」頁：電腦沒有 av-set／np-set，手機沒有 m-card-av／m-logout／換大頭貼；字只在元件裡', from: 'profile-panel.test.mjs:304', lf: true },
  ],
  'app/ui/parts/update-panel.mjs': [
    { op: 'match', pat: /PLAY_BUTTON_LABEL/, why: '畫面接線：更新頁、設定列、分頁紅點', from: 'play-update.test.mjs:64' },
    { op: 'match', pat: /<asn-toggle v-if="has\('toggle'\)" :model-value="autoCheck" label="自動檢查更新" @change="v => \$emit\('toggle', v\)">/, why: '接線：設定頁開關與立即檢查、存檔欄位、--shot 不檢查、Rust 指令註冊', from: 'update.test.mjs:120' },
    { op: 'match', pat: /@click="\$emit\('check'\)"[^>]*>立即檢查</, why: '接線：設定頁開關與立即檢查、存檔欄位、--shot 不檢查、Rust 指令註冊', from: 'update.test.mjs:121' },
  ],
  'app/ui/parts/phone-frame.mjs': [
    { op: 'match', pat: /<img class="m-pic"[^>]*width="44" height="44"/, why: '手機頁面：不載電腦端的樣式與腳本；觸控目標有放大；電腦版頁面沒被改成手機版', from: 'android.test.mjs:205', lf: true },
    { op: 'match', pat: /<li v-for="it in view\.offline\.items"[^>]*:role="it\.key \? 'button' : null"[^>]*@click="\$emit\('pick-offline', it\)"/, why: '「N 人離線」名單：能點的列（有成員鍵）有 role、aria-label、Enter／空白鍵；點了先收起名單再交給上層', from: 'group-member-jump.test.mjs:28' },
    { op: 'match', pat: /v-if="view\.more"/, why: '入口：手機群組分組永遠顯示並有建立／加入；電腦「對話」分頁的群組可點進對話；對話標頭有邀請', from: 'groups-template.test.mjs:72', msg: '一對一與群組對話的「⋯」', lf: true },
    { op: 'match', pat: /@click="pickRow\(i\)"><line-icon class="mi-ic"[^>]*:name="itemIcon\(i\)"/, why: '電腦「更多」與手機「⋯」的範本都用 itemIcon 畫圖示（同一個 key 對到同一個圖）', from: 'line-icons.test.mjs:73', lf: true },
    { op: 'match', pat: /@click="\$emit\('pick', \{ kind: 'group', key: g\.key \}\)"><line-icon class="mi-ic" :name="itemIcon\(g\)"/, why: '電腦「更多」與手機「⋯」的範本都用 itemIcon 畫圖示（同一個 key 對到同一個圖）', from: 'line-icons.test.mjs:74', lf: true },
    { op: 'match', pat: /v-for="i in view\.rows"/, why: '接線：三處選單都用 aria-disabled＋說明小字，不靠隱藏；點反灰項目不送出也不收起選單', from: 'menu-fixed.test.mjs:96', lf: true },
    { op: 'match', pat: /<button class="m-icon-btn m-head-more" type="button" :aria-label="MORE_ARIA" v-if="view\.more" @click="\$emit\('more'\)">/, why: '接線：對話分頁直接就是最後那一則（#1438，回到 0.2.17）、沒有最後一則時顯示提示；「⋯」只在有選單項目時出現；選單在分頁外層、觸控目標 ≥ 44px', from: 'mobile-ops.test.mjs:142', msg: '只有選單有項目（夥伴管理或邀請別人）才顯示「⋯」', lf: true },
    { op: 'match', pat: /m-head-more[\s\S]*?<circle[\s\S]*?<circle[\s\S]*?<circle/, why: '接線：對話分頁直接就是最後那一則（#1438，回到 0.2.17）、沒有最後一則時顯示提示；「⋯」只在有選單項目時出現；選單在分頁外層、觸控目標 ≥ 44px', from: 'mobile-ops.test.mjs:143', msg: '「⋯」是三個點的 SVG（與其他圖示按鈕同一套）', lf: true },
    { op: 'match', pat: /v-for="i in view\.rows"[^>]*:aria-disabled="i\.ok \? 'false' : 'true'"[^>]*:aria-describedby="i\.ok \? null : 'ops-why-' \+ i\.key"/, why: '接線：送出走手機的 Rust 指令、先過 opFormError、輪詢用 runPartnerOp；不能按的不送', from: 'mobile-ops.test.mjs:163', msg: '不能按的項目反灰（aria-disabled）並連到說明', lf: true },
    { op: 'notMatch', pat: /v-for="i in view\.rows"[^>]*:disabled=/, why: '接線：送出走手機的 Rust 指令、先過 opFormError、輪詢用 runPartnerOp；不能按的不送', from: 'mobile-ops.test.mjs:164', msg: '不用原生 disabled（讀得到說明、仍可聚焦）', lf: true },
    { op: 'match', pat: /<small class="asn-why" :id="'ops-why-' \+ i\.key" v-if="!i\.ok && i\.why">\{\{ i\.why \}\}<\/small>/, why: '接線：送出走手機的 Rust 指令、先過 opFormError、輪詢用 runPartnerOp；不能按的不送', from: 'mobile-ops.test.mjs:165', msg: '手機沒有 hover，原因寫在項目下面的小字', lf: true },
    { op: 'match', pat: /:aria-label="MORE_ARIA" v-if="view\.more" @click="\$emit\('more'\)"/, why: '手機接線：對話頁不放任何按鈕列（手機版、電腦版都沒有）；⋯ 在；ACP 有型號下拉；群組／邀請排在管理項目之後', from: 'models-mobile-539.test.mjs:143' },
    { op: 'has', pat: "MORE_ARIA: '更多操作'", why: '手機接線：對話頁不放任何按鈕列（手機版、電腦版都沒有）；⋯ 在；ACP 有型號下拉；群組／邀請排在管理項目之後', from: 'models-mobile-539.test.mjs:143' },
  ],
}
