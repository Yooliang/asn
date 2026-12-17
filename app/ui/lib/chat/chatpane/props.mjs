// 對話區的 props 定義（#2479 清債，只搬不改）：原本是 chatpane.mjs 裡 ChatPane 的 props。
export const CHATPANE_PROPS = {
    phone: { type: Boolean, default: false },      // 手機：對話裡的圖片自動下載的大小門檻較小（1.5 MB，電腦 3 MB）、圖框較小、動作列多「分享」（#1911）
    friend: { type: Object, default: null },
    me: { type: Object, default: () => ({ nick: '我', status: 'online' }) },
    eventHub: { type: Object, default: null },     // 事件中心（#2038）：傳給終端三個元件（TermView、RemoteView、RemoteInput）；沒有終端的畫面不用給
    friendAv: { type: String, default: '' },       // 大頭貼圖片網址（自動產生或設備上傳）
    meAv: { type: String, default: '' },
    log: { type: Array, default: () => [] },
    dpMode: { type: String, default: 'left' },     // 頭像模式：left／right＝側欄；inline＝頭像在每則訊息旁
    toolbar: { type: String, default: 'top' },     // 工具列位置：top（輸入框上方）／bottom（輸入框下方）
    bubble: { type: String, default: 'none' },     // 文字底色：none／color／auto
    dpLocked: { type: Boolean, default: false },     // 窗太窄被自動收起：展開鈕反灰
    dpCollapsed: { type: Boolean, default: false },  // 側欄收合（只對 left／right 有意義）
    active: { type: Boolean, default: true },      // 整合模式下只有目前分頁是 true；變成 true 時捲到底並聚焦輸入框
    camera: { type: Boolean, default: false },     // 手機：輸入列放相機鈕（#1490），按了直接開系統相機拍照傳出；電腦不放
    screen: { type: Object, default: null },
    winMode: { type: String, default: 'split' },   // split｜merged：整合模式用較短的輸入提示
    photoApi: { type: Object, default: null },     // photoApi.fetch 回 {data_url}、photoApi.save 回路徑：放大看與另存（Rust 端，金鑰不在前端）；沒給就不能放大
    shotApi: { type: Object, default: null },      // 截圖（lib/core/tauri.mjs 的 shotApi）；沒給或這個系統不支援就沒有截圖鈕
    noBar: { type: Boolean, default: false },
    // 看別台終端的「在畫面上」：手機把 active 固定給 false（不搶焦點），另外用這個告訴元件對話分頁正開著；沒給就跟 active 一樣
    viewActive: { type: Boolean, default: null },      // 手機對話頁：上方不放功能列（管理項目在手機頁自己的「⋯」），個人訊息也不拿掉「背景工作 N 件」
    agentApi: { type: Object, default: null },     // 上方功能列用（lib/core/tauri.mjs 的 transport）；沒給就沒有功能列
    termViewApi: { type: Object, default: null },
    remoteInputApi: { type: Object, default: null },  // 在別台夥伴的畫面打字（lib/core/tauri.mjs 的 remoteInputApi，0.2.10）；只有電腦版會給
    remoteViewApi: { type: Object, default: null },   // 看別台電腦上夥伴的畫面（lib/core/tauri.mjs 的 remoteViewApi）；只有電腦版會給   // 在畫面裡看終端（lib/core/tauri.mjs 的 termViewApi）；只有電腦版會給
    selfNode: { type: String, default: '' },       // 這台設備的節點代號（只拿來判斷是不是本機的視窗，不顯示）
    voice: { type: Object, default: null },        // 語音功能（lib/voice/voice-ui.mjs 的 createVoiceUi）；沒給就沒有念出訊息與麥克風
    speakApi: { type: Object, default: null },     // 手機的念出訊息（lib/mobile/mobile-speak.mjs 的 createMobileSpeaker）：只管喇叭鈕，不帶麥克風；電腦不給，用 voice
    hideBusyWarn: { type: Boolean, default: false },  // 手機版：對方忙碌時不顯示黃色說明條（標題列已改黃底）
    callApi: { type: Object, default: null },      // 手機版的通話（lib/mobile/mobile-call.mjs 的 createMobileCall 工廠，另帶 phaseText）；電腦版不給，通話走 voice.newCall
    dictApi: { type: Object, default: null },     // 手機版的語音輸入（{ newDictation({ hints, onText }) }，工廠見 lib/mobile/mobile-dictation.mjs）；沒給或這支手機沒有語音辨識服務就沒有語音輸入鈕
    loadOlder: { type: Function, default: null },
    hintNames: { type: Array, default: () => [] },  // 名單上的夥伴（給語音辨識偏向名字用，選填）；通話對象自己一定會帶
    enterSends: { type: Boolean, default: true },  // Enter 直接送出（電腦預設）；手機的軟鍵盤 Enter 是換行，傳送靠按鈕
    askBox: { type: Object, default: null },
    askBody: { type: Object, default: null },
    roomCards: { type: Array, default: () => [] },  // 群組：待主持人確認的請求卡片（lib/rooms/groups.mjs 的 confirmCards）；非群組不用
    groupMenu: { type: Boolean, default: false },   // 電腦版：對話上方大按鈕區的「群組」（邀請、輸入邀請碼、加 AI、成員與設定）與一對一「管理」裡的邀請；手機版有自己的「⋯」，不開這個
    skin: { type: String, default: '' },           // 外觀（lib/settings/skin.mjs）：只有 line 才多輸出 LINE 版面要的節點；其他外觀的畫面一個節點都不變
    showBack: { type: Boolean, default: false },   // LINE 外觀標題列的「返回」（只在窄視窗單窗格時由名單視窗給 true）
    openMember: { type: Function, default: null },   // 群組：點成員（發言者的名字、頭像、「N 人離線」名單）跳到跟他的一對一（#1515）；收（成員鍵, 夥伴代號）；回 false＝找不到這位（沒有夥伴代號、不在夥伴名單）
    piModelsFor: { type: Function, default: null },   // 電腦版名單視窗：別台電腦的 pi 模型清單（給大按鈕「切換模型」用，和名單右鍵同一份）
    opNote: { type: Object, default: null },   // 手機：目前這位夥伴的操作進度或結果（runBanner 的結果）；進行中取代最下面那條「上次接收訊息」（#2177）。電腦版由功能列自己回報，不用給
    usageBar: { type: Boolean, default: true },   // 對話底部用量列（#2708）：手機的開關（設定→外觀）；關掉＝閒著時底部沒有那一條。電腦一律給 true
    usageApi: { type: Object, default: null },     // 校準數字用：{ usageGet(夥伴代號), usageRecalc(夥伴代號) }（本機夥伴用 usageGet 的結果蓋過同步來的）；沒給就退回 agentApi，兩個都沒有時按下去在原處說明目前不能算。重新起算用 partnerUsageSince(body)：先找 usageApi、再找 agentApi（電腦是 transport、手機是抽屜接的那一組），都沒有就說要先更新
    compactLimit: { type: Number, default: null },    // 本機設定的「壓縮幾次自動交接」（只對本機夥伴用；後台不帶這個數字）；沒有就不亮琥珀
    usageAccount: { type: Function, default: null },   // 這位夥伴目前的帳號（收夥伴，回 { vendor, email } 或 null）：從既有帳號對照查；沒給或查不到就不顯示帳號，不寫死
    beingViewed: { type: Array, default: () => [] },   // 別台電腦正連到這台的夥伴終端（Rust 的 term-being-viewed 事件，形狀見 lib/term/term-viewed.mjs）：底部訊息列寫「誰正在遠端查看／操控」；電腦版名單視窗與對話視窗給，手機不給
}
