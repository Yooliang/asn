// 文字規則表（docs-other）：被搜的字原樣搬自原測試檔，from＝原測試檔:行號；欄位與判斷方式見 ../../text-rules.test.mjs、../engine.mjs
export default {
  '.github/pull_request_template.md': [
    { op: 'match', pat: /復發單號/, why: '範本的關鍵字與檢查程式的三項一致（改了範本文字就要一起改程式，否則找不到那一項）', from: 'pr-checklist.test.mjs:43', lf: true },
    { op: 'match', pat: /免檢查表/, why: '範本的關鍵字與檢查程式的三項一致（改了範本文字就要一起改程式，否則找不到那一項）', from: 'pr-checklist.test.mjs:44', lf: true },
    { op: 'match', pat: /「只改一邊：原因」/, why: '範本的關鍵字與檢查程式的三項一致（改了範本文字就要一起改程式，否則找不到那一項）', from: 'pr-checklist.test.mjs:46', lf: true },
    { op: 'match', pat: /「不是復發：原因」/, why: '範本的關鍵字與檢查程式的三項一致（改了範本文字就要一起改程式，否則找不到那一項）', from: 'pr-checklist.test.mjs:47', lf: true },
    { op: 'match', pat: /「復發單號：#單號」/, why: '範本的關鍵字與檢查程式的三項一致（改了範本文字就要一起改程式，否則找不到那一項）', from: 'pr-checklist.test.mjs:48', lf: true },
    { op: 'match', pat: /沒有新增就填「無」/, why: '範本的第四項問句與檢查程式的關鍵字一致，而且範本教人填「無」', from: 'pr-checklist.test.mjs:154', lf: true },
    { op: 'match', pat: /^\s*先搜再寫：/m, why: '範本第四項教人另外寫一行「先搜再寫：…」（有新增共用東西時；關鍵字與檢查程式的 SEARCH_KEY 一致）', from: 'pr-checklist-search-first.test.mjs:1', lf: true },
  ],
  '.gitignore': [
    { op: 'match', pat: /^\*\.key$/m, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:147' },
    { op: 'match', pat: /^site_official\/public\/update\/\*\.exe$/m, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:148' },
    { op: 'match', pat: /^site_official\/public\/update\/\*\.sig$/m, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:149' },
  ],
  'docs/ASN-VENDOR-ICONS.md': [
    { op: 'match', pat: /CC0/, why: '授權文件存在且提到 CC0', from: 'vendor-icons.test.mjs:28' },
    { op: 'match', pat: /vendor-icons/, why: '授權文件存在且提到 CC0', from: 'vendor-icons.test.mjs:29' },
  ],
  'docs/TEAM-FLOW.md': [
    { op: 'has', pat: '開發紀律.md', why: 'docs/TEAM-FLOW.md 只是指向開發紀律，不准寫回規則', from: 'rules-single-source.test.mjs:77', msg: 'TEAM-FLOW 要指向開發紀律', lf: true },
  ],
  'docs/release/自動發佈運行手冊.md': [
    { op: 'match', pat: /巡檢不再自己貼群組；告警由 ASN 電腦版代寄，群組設在 `bridge\.json` 的 `sys_alert_room`/, why: '排版：巡檢告警那段結尾的括號各占一行；運行手冊的 --room 說明改成由電腦版代寄', from: 'sys-alert-bar-2440.test.mjs:85' },
    { op: 'notMatch', pat: /`--room` 是回報訊息要貼的群組/, why: '排版：巡檢告警那段結尾的括號各占一行；運行手冊的 --room 說明改成由電腦版代寄', from: 'sys-alert-bar-2440.test.mjs:86' },
  ],
  'docs/版本規劃.md': [
    { op: 'has', pat: '開發紀律.md', why: 'docs/版本規劃.md 不准有手寫的「已發」表、「開發順序」表或規則小節', from: 'rules-single-source.test.mjs:90', msg: '版本規劃要指向開發紀律', lf: true },
    { op: 'has', pat: '## 調整紀錄', why: 'docs/版本規劃.md 不准有手寫的「已發」表、「開發順序」表或規則小節', from: 'rules-single-source.test.mjs:91', msg: '版本規劃要保留「調整紀錄」', lf: true },
  ],
  'docs/畫面規範.md': [
    { op: 'match', pat: /^## 四之一、訊息與提示的位置/m, why: '#2425 規範那一章存在，守門訊息指到的章名對得上', from: 'hint-classes.test.mjs:282' },
    { op: 'match', pat: /hint-classes\.test\.mjs/, why: '#2425 規範那一章存在，守門訊息指到的章名對得上', from: 'hint-classes.test.mjs:283' },
  ],
  'docs/設定值清單.md': [
    { op: 'hasNot', pat: 'cat.tabs', why: '#1547 文件與紀律：設定值清單沒有「分頁與分組」分類；開發紀律寫了「外觀選項用不到就隱藏」', from: 'appearance-options-1547.test.mjs:123', lf: true },
    { op: 'notMatch', pat: /^## .*（`tabs`）/m, why: '#1547 文件與紀律：設定值清單沒有「分頁與分組」分類；開發紀律寫了「外觀選項用不到就隱藏」', from: 'appearance-options-1547.test.mjs:124', lf: true },
    { op: 'has', pat: '現代 Flat 藏「工具列位置」；清新 Bubble 藏「頭像模式」「文字底色」「分頁依」', why: '依外觀藏起來：清新 Bubble 藏「頭像模式」「文字底色」「分頁依」、現代 Flat 藏「工具列位置」，藏起來是整個不在畫面上（不是變灰）；清單的說明跟程式一致', from: 'look-panel.test.mjs:163', msg: '設定值清單裡的說明還在，而且跟上面一致', lf: true },
  ],
  'docs/開發紀律.md': [
    { op: 'has', pat: '流程規則只有這一份', why: '開發紀律開頭寫明「流程規則只有這一份」，並有第零節與規則對照表', from: 'rules-single-source.test.mjs:34', msg: '開發紀律開頭要寫明流程規則只有這一份', lf: true },
    { op: 'has', pat: '## 零、規則怎麼立', why: '開發紀律開頭寫明「流程規則只有這一份」，並有第零節與規則對照表', from: 'rules-single-source.test.mjs:35', msg: '開發紀律要有第零節「規則怎麼立」', lf: true },
  ],
  'patches/wezterm/0003-mux-server-heartbeat.patch': [
    { op: 'match', pat: /std::env::remove_var\(ENV_NAME\)/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:173', msg: '讀完要立刻 remove_var，窗格才不會繼承' },
    { op: 'match', pat: /\+\s+let asn_heartbeat_path = asn_heartbeat::take_env\(\);/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:174' },
    { op: 'match', pat: /spawn_into_main_thread\(async move \{ task\(\) \}\)\.detach\(\)/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:177', msg: '要 detach，否則任務會被取消' },
    { op: 'notMatch', pat: /Cargo\.(toml|lock)/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:179', msg: '補丁不能動 Cargo.toml／Cargo.lock' },
  ],
  'app/.gitignore': [
    { op: 'match', pat: /^src-tauri\/resources\/$/m, why: '下載的檔不進 git；發版與正式建置都會先取得；只在 Windows 取', from: 'wezterm-bundle.test.mjs:174', lf: true },
    { op: 'match', pat: /^\.cache\/$/m, why: '下載的檔不進 git；發版與正式建置都會先取得；只在 Windows 取', from: 'wezterm-bundle.test.mjs:174', lf: true },
  ],
  'app/test/ui/login-e2e-bind.test.mjs': [
    { op: 'match', pat: /tmpOut\('key-skipped'\), defaultExe/, why: '需要 ASN_SHOT_LOGIN 的 e2e 都用 hooks 版 exe', from: 'hooks-proof.test.mjs:150', msg: '不需要登入的情境繼續測正式版', lf: true },
  ],
  'plugins/claude-mod/skills/asn/SKILL.md': [
    { op: 'match', pat: /^---\r?\nname: asn\r?\ndescription: .+/m, why: 'asn 技能：SKILL.md 檔頭齊全，ASN 的 CHANGELOG.md 跟著打包進技能資料夾', from: 'claude-mod-bundle.test.mjs:49', msg: 'SKILL.md 檔頭要有 name: asn 與 description' },
    { op: 'has', pat: 'CHANGELOG.md', why: 'asn 技能：SKILL.md 檔頭齊全，ASN 的 CHANGELOG.md 跟著打包進技能資料夾', from: 'claude-mod-bundle.test.mjs:50', msg: 'SKILL.md 要指向更新說明' },
    { op: 'match', pat: /\| 群組裡做危險操作前，請主持人確認 \| `asn-cli room confirm-request --room/, why: '技能文件：被別人點名時創建性的事直接做；危險操作先請主持人確認、放行才做、只能用一次；有對應的 asn-cli 指令', from: 'groups-skill.test.mjs:25', lf: true },
    { op: 'match', pat: /\| 查主持人有沒有放行 \| `asn-cli room confirm-status/, why: '技能文件：被別人點名時創建性的事直接做；危險操作先請主持人確認、放行才做、只能用一次；有對應的 asn-cli 指令', from: 'groups-skill.test.mjs:26', lf: true },
    { op: 'match', pat: /\| 要本人給密碼或一次性代碼 \| `asn-cli secret request --purpose [^\n]*一定用管線接給程式；直接執行會把密碼印進你自己的對話[^\n]*不要用選項框/, why: '技能文件：要本人給密碼或一次性代碼走密碼請求，一定接管線、不用選項框、不貼在信裡', from: '#2848', lf: true },
  ],
  'site_official/public/i/index.html': [
    { op: 'notMatch', pat: /<script(?![^>]*\ssrc=)/, why: '邀請頁：只有同源腳本、不被索引；有「打開 ASN」、複製邀請碼、下載連結與一次性 24 小時說明', from: 'groups-invite-site.test.mjs:29', msg: '不能有行內程式', lf: true },
    { op: 'match', pat: /<script type="module" src="\/i\/i\.js">/, why: '邀請頁：只有同源腳本、不被索引；有「打開 ASN」、複製邀請碼、下載連結與一次性 24 小時說明', from: 'groups-invite-site.test.mjs:29', lf: true },
    { op: 'match', pat: /name="robots" content="noindex"/, why: '邀請頁：只有同源腳本、不被索引；有「打開 ASN」、複製邀請碼、下載連結與一次性 24 小時說明', from: 'groups-invite-site.test.mjs:30', lf: true },
    { op: 'match', pat: /name="referrer" content="no-referrer"/, why: '邀請頁：只有同源腳本、不被索引；有「打開 ASN」、複製邀請碼、下載連結與一次性 24 小時說明', from: 'groups-invite-site.test.mjs:30', lf: true },
    { op: 'notMatch', pat: /https?:\/\/(?!asnmessenger\.web\.app)/, why: '邀請頁：只有同源腳本、不被索引；有「打開 ASN」、複製邀請碼、下載連結與一次性 24 小時說明', from: 'groups-invite-site.test.mjs:32', msg: '不引用外部資源', lf: true },
  ],
  'site_official/public/index.html': [
    { op: 'notMatch', pat: /尚未開放|即將開放下載|aria-disabled="true"/, why: '官網首頁下載按鈕（0.1.111）：連到 latest.json 現在這版的安裝檔，兩顆都是；發版腳本會把連結換成新版；沒有「尚未開放」', from: 'update.test.mjs:163' },
  ],
  'supabase/functions/_shared/groups.ts': [
    { op: 'match', pat: /"group_confirm_decide"/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:36', lf: true },
  ],
  'supabase/functions/relay/index.ts': [
    { op: 'has', pat: 'for (const t of rosterBellTopics(data)) await ring(t, ROSTER_BELL);', why: '接線：後台只有寄信和名單兩處帶種類；群組那條路不帶', from: 'bell-rooms-2161.test.mjs:148' },
    { op: 'has', pat: 'for (const t of bellTopicsOf(sent)) await ring(t, MAIL_BELL);', why: '接線：後台只有寄信和名單兩處帶種類；群組那條路不帶', from: 'bell-rooms-2161.test.mjs:149' },
    { op: 'match', pat: /action === "read_sync"\) \{[\s\S]*?signedUserId\(accountDeps\.verifyJwt, req\.headers\.get\(SIGN_HEADER\)\)[\s\S]*?requestReadSync\(/, why: '守門：兩端 transport、Rust 指令（電腦與手機清單都有）、本人簽章、後台只對 read_sync 讀簽章', from: 'read-sync.test.mjs:206', lf: true },
  ],
  'supabase/migrations/20261021070000_asn_remote_update.sql': [
    { op: 'match', pat: /owner_user = p_user/, why: '後台 migration：沒被套用也要能讀出規則（擁有者限定、30 分鐘過期、只授權 service_role）', from: 'remote-update.test.mjs:83', lf: true },
    { op: 'match', pat: /interval '30 minutes'/, why: '後台 migration：沒被套用也要能讀出規則（擁有者限定、30 分鐘過期、只授權 service_role）', from: 'remote-update.test.mjs:84', lf: true },
    { op: 'notMatch', pat: /grant execute[^;]*to (anon|authenticated|public)/, why: '後台 migration：沒被套用也要能讀出規則（擁有者限定、30 分鐘過期、只授權 service_role）', from: 'remote-update.test.mjs:85', lf: true },
  ],
  'docs/skill/SKILL.md': [
    { op: 'notMatch', pat: /Node 版收寄信指令正在退場|沿用 Node 版/, why: '#2614：寄信技能說明的 Linux 無畫面節點指向 Rust 無視窗版', from: 'no-sendmjs-docs-2614.test.mjs:52', msg: 'Node 版已刪除，不可再寫正在退場或沿用', lf: true },
  ],
}
