// 文字規則表（scripts-ci）：被搜的字原樣搬自原測試檔，from＝原測試檔:行號；欄位與判斷方式見 ../../text-rules.test.mjs、../engine.mjs
export default {
  '.github/scripts/recur-report.mjs': [
    { op: 'match', pat: /import \{[^}]*\bscanRecurrences\b[^}]*\} from '\.\/pr-checklist\.mjs'/, why: '守門：復發報告只讀 git、不連網路，判斷不另寫一份（從 pr-checklist.mjs 匯入）', from: 'recur-report.test.mjs:189' },
    { op: 'match', pat: /import \{[^}]*\bisFixTitle\b[^}]*\bticketNumbers\b[^}]*\} from '\.\/pr-checklist\.mjs'/, why: '守門：復發報告只讀 git、不連網路，判斷不另寫一份（從 pr-checklist.mjs 匯入）', from: 'recur-report.test.mjs:190' },
    { op: 'match', pat: /import \{[^}]*\bhistoryLines\b[^}]*\} from '\.\/pr-checklist\.mjs'/, why: '守門：復發報告只讀 git、不連網路，判斷不另寫一份（從 pr-checklist.mjs 匯入）', from: 'recur-report.test.mjs:191' },
    { op: 'notMatch', pat: /(?:function|const|let|var)\s+(?:isFixTitle|ticketNumbers|scanRecurrences|isReleaseTitle|historyLines)\b/, why: '守門：復發報告只讀 git、不連網路，判斷不另寫一份（從 pr-checklist.mjs 匯入）', from: 'recur-report.test.mjs:193' },
    { op: 'notMatch', pat: /\bfetch\(|node:https?|node:net|child_process|\bgh\b|api\.github\.com/, why: '守門：復發報告只讀 git、不連網路，判斷不另寫一份（從 pr-checklist.mjs 匯入）', from: 'recur-report.test.mjs:194' },
  ],
  '.github/scripts/wezterm-build-linux.sh': [
    { op: 'match', pat: /ASN_PATCHES="\$\(git -C "\$SRC" log --format=%s \| sed -n "s\/\^asn patch: \/\/p"/, why: '#2006 產物的 SOURCE.txt 照實寫出 ASN 修補：Linux 包列出套了哪些修補，用詞統一為「ASN 修補」，不再寫「只多套用 #7706」', from: 'wezterm-apply-patches.test.mjs:149' },
    { op: 'match', pat: /ASN 修補 \$\{ASN_PATCHES\}/, why: '#2006 產物的 SOURCE.txt 照實寫出 ASN 修補：Linux 包列出套了哪些修補，用詞統一為「ASN 修補」，不再寫「只多套用 #7706」', from: 'wezterm-apply-patches.test.mjs:150' },
    { op: 'match', pat: /\[ -n "\$ASN_PATCHES" \] \|\| \{ echo "::error::/, why: '#2006 產物的 SOURCE.txt 照實寫出 ASN 修補：Linux 包列出套了哪些修補，用詞統一為「ASN 修補」，不再寫「只多套用 #7706」', from: 'wezterm-apply-patches.test.mjs:151', msg: '找不到修補要失敗，不能寫出空白' },
    { op: 'match', pat: /cargo test --locked --release -p wezterm-mux-server --bin wezterm-mux-server asn_heartbeat/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:183' },
    { op: 'match', pat: /wezterm-heartbeat-test\.sh" "\$WEZ" "\$MUX"/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:184' },
  ],
  '.github/scripts/wezterm-heartbeat-test.sh': [
    { op: 'match', pat: /HBENV_ABSENT/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:186', msg: '要驗窗格環境沒有 ASN_MUX_HEARTBEAT' },
    { op: 'match', pat: /案例 B：沒設/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:187', msg: '要驗沒設變數不產生檔案' },
  ],
  '.github/scripts/wezterm-procinfo-cycle-test.sh': [
    { op: 'match', pat: /ONLY_7706="\$\(git rev-list --max-count=1 --invert-grep --grep='\^asn patch: ' HEAD\)"/, why: '#1992 長鏈紅燈對照用明確的 #7706 commit，不靠 HEAD~1（多一份修補時語意才不會變）', from: 'wezterm-apply-patches.test.mjs:137' },
    { op: 'match', pat: /git log -1 --format=%s "\$PATCH_SHA"/, why: '#1992 長鏈紅燈對照用明確的 #7706 commit，不靠 HEAD~1（多一份修補時語意才不會變）', from: 'wezterm-apply-patches.test.mjs:138', msg: '要核對它就是 #7706 的 cherry-pick' },
    { op: 'match', pat: /git checkout "\$ONLY_7706" -- "\$FILE"/, why: '#1992 長鏈紅燈對照用明確的 #7706 commit，不靠 HEAD~1（多一份修補時語意才不會變）', from: 'wezterm-apply-patches.test.mjs:139' },
  ],
  '.github/scripts/wezterm-release-prepare.sh': [
    { op: 'notMatch', pat: /-asn\.\d/, why: '#1896 發佈前檢查不寫死後綴：wezterm-release-prepare.sh 用 ${ASN_SUFFIX}', from: 'wezterm-bundle.test.mjs:64', msg: '不能寫死 -asn.N', lf: true },
    { op: 'match', pat: /wezterm-\$\{UPSTREAM_TAG\}-\$\{ASN_SUFFIX\}\.\$\{l\}\.tar\.xz/, why: '#1896 發佈前檢查不寫死後綴：wezterm-release-prepare.sh 用 ${ASN_SUFFIX}', from: 'wezterm-bundle.test.mjs:65', lf: true },
    { op: 'match', pat: /"\$\{ASN_SUFFIX:\?\}"/, why: '#1896 發佈前檢查不寫死後綴：wezterm-release-prepare.sh 用 ${ASN_SUFFIX}', from: 'wezterm-bundle.test.mjs:66', msg: '要求 ASN_SUFFIX 必須有值', lf: true },
  ],
  '.github/workflows/asn-pr-checklist.yml': [
    { op: 'match', pat: /pull_request:/, why: '守門：workflow 只用 pull_request 事件、只讀權限、不用任何外部 action 以外的相依（只 checkout 與 setup-node，釘 SHA）', from: 'pr-checklist.test.mjs:223', lf: true },
    { op: 'match', pat: /types: \[opened, edited, synchronize, reopened, labeled, unlabeled/, why: '守門：workflow 只用 pull_request 事件、只讀權限、不用任何外部 action 以外的相依（只 checkout 與 setup-node，釘 SHA）', from: 'pr-checklist.test.mjs:224', lf: true },
    { op: 'match', pat: /permissions:\n  contents: read/, why: '守門：workflow 只用 pull_request 事件、只讀權限、不用任何外部 action 以外的相依（只 checkout 與 setup-node，釘 SHA）', from: 'pr-checklist.test.mjs:225', lf: true },
    { op: 'match', pat: /node \.github\/scripts\/pr-checklist\.mjs/, why: '守門：workflow 只用 pull_request 事件、只讀權限、不用任何外部 action 以外的相依（只 checkout 與 setup-node，釘 SHA）', from: 'pr-checklist.test.mjs:229', lf: true },
  ],
  '.github/workflows/asn-release-linux.yml': [
    { op: 'notMatch', pat: /--skip|continue-on-error/, why: '11 測試全跑、不略過：npm test、test:rust、金鑰庫、e2e、冒煙、npm run build 都在，且順序正確', from: 'release-linux-workflow-guard.test.mjs:202', lf: true },
  ],
  '.github/workflows/asn-release.yml': [
    { op: 'notMatch', pat: /--features[ =]test-hooks/, why: 'Windows 發版與演練：LENIENT 與 hooks 版要求在同一步；演練走 release-ci.mjs（含證明）', from: 'hooks-proof.test.mjs:135' },
    { op: 'notMatch', pat: /android|ndk|play-upload|release-play/i, why: '各 job 的接線：desktop 建置後才 npm test 且不略過；attest 只拿安裝檔；其他 job 不碰 attest-build-provenance', from: 'release-workflow-guard.test.mjs:636', msg: '這一版不含 Play 的建置與上傳', lf: true },
    { op: 'match', pat: /ASN_SHOT_TOAST_LENIENT: '1'/, why: '發版 workflow：只在發版 e2e 步驟開放寬，有警告時寫摘要並上傳截圖，整步沒有 continue-on-error', from: 'shot-png.test.mjs:82' },
    { op: 'match', pat: /Windows 截圖疑似空白，請看產物/, why: '發版 workflow：只在發版 e2e 步驟開放寬，有警告時寫摘要並上傳截圖，整步沒有 continue-on-error', from: 'shot-png.test.mjs:83' },
    { op: 'match', pat: /GITHUB_STEP_SUMMARY/, why: '發版 workflow：只在發版 e2e 步驟開放寬，有警告時寫摘要並上傳截圖，整步沒有 continue-on-error', from: 'shot-png.test.mjs:84' },
    { op: 'match', pat: /failure\(\) \|\| steps\.shotwarn\.outputs\.warn == 'true'/, why: '發版 workflow：只在發版 e2e 步驟開放寬，有警告時寫摘要並上傳截圖，整步沒有 continue-on-error', from: 'shot-png.test.mjs:85' },
    { op: 'notMatch', pat: /continue-on-error/, why: '發版 workflow：只在發版 e2e 步驟開放寬，有警告時寫摘要並上傳截圖，整步沒有 continue-on-error', from: 'shot-png.test.mjs:86' },
  ],
  '.github/workflows/site-deploy.yml': [
    { op: 'has', pat: 'tools/release/FIREBASE_TOOLS_VERSION', why: '6 步驟內容：跑 site_predeploy、固定版本 firebase-tools 來自 FIREBASE_TOOLS_VERSION；壞例子會紅', from: 'site-deploy-workflow-guard.test.mjs:206', lf: true },
  ],
  '.github/workflows/wezterm-build.yml': [
    { op: 'match', pat: /cargo test --locked --release -p wezterm-mux-server --bin wezterm-mux-server asn_heartbeat/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:181' },
    { op: 'match', pat: /wezterm-heartbeat-test\.sh "\$rel\/wezterm\.exe" "\$rel\/wezterm-mux-server\.exe" .* --windows/, why: '#1897 補丁 0003：窗格環境守門與心跳實測接進 workflow（拿掉就紅）', from: 'wezterm-apply-patches.test.mjs:182' },
  ],
  'relay/asn/scripts/aegis/asn-bridge-shadow.service': [
    { op: 'notMatch', pat: /^\s*Conflicts=/m, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:13', msg: '不得有 Conflicts=' },
    { op: 'match', pat: /^User=cwen0708$/m, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:14' },
    { op: 'match', pat: /^ExecStart=\/home\/cwen0708\/asn-bridge\/asn-bridge run --engine-only$/m, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:15' },
    { op: 'match', pat: /^Environment=ASN_HOME=\/home\/cwen0708\/\.asn-rs$/m, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:16' },
    { op: 'match', pat: /^Environment=ASN_ENGINES=aegis$/m, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:17' },
    { op: 'match', pat: /^Environment=ASN_RELAY_ID=aegis-rs$/m, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:18' },
    { op: 'match', pat: /^Restart=on-failure$/m, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:19' },
    { op: 'hasNot', pat: '\r', why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:20', msg: '要是 LF' },
    { op: 'notMatch', pat: /KEY=/, why: '單元：必要設定都在，且不與舊單元互斥', from: 'aegis-shadow.test.mjs:21', msg: '單元裡不放金鑰' },
  ],
  'relay/asn/scripts/cdp-lib.mjs': [
    { op: 'has', pat: 'DevToolsActivePort', why: '#1954 開瀏覽器的腳本都經 launchBrowser 取得偵錯連線，而 launchBrowser 用 readDevToolsPort（兄弟副本不留直接讀檔）', from: 'devtools-port.test.mjs:64', msg: '前提：cdp-lib 的 launchBrowser 會開瀏覽器讀偵錯連線檔' },
    { op: 'match', pat: /await readDevToolsPort\(portFile\)/, why: '#1954 開瀏覽器的腳本都經 launchBrowser 取得偵錯連線，而 launchBrowser 用 readDevToolsPort（兄弟副本不留直接讀檔）', from: 'devtools-port.test.mjs:65' },
    { op: 'notMatch', pat: /readFileSync\(portFile/, why: '#1954 開瀏覽器的腳本都經 launchBrowser 取得偵錯連線，而 launchBrowser 用 readDevToolsPort（兄弟副本不留直接讀檔）', from: 'devtools-port.test.mjs:66', msg: 'cdp-lib 不能直接讀 portFile' },
    { op: 'match', pat: /launchBrowser\(\{ browserPath, profile, fatal, \.\.\.launch \}\)/, why: '#1954 開瀏覽器的腳本都經 launchBrowser 取得偵錯連線，而 launchBrowser 用 readDevToolsPort（兄弟副本不留直接讀檔）', from: 'devtools-port.test.mjs:67', msg: 'cdp-lib 的 makeBrowserSession.start 要經 launchBrowser 開瀏覽器' },
    { op: 'match', pat: /const cdp = await start\(\{ \.\.\.startOpts,/, why: '#1954 開瀏覽器的腳本都經 launchBrowser 取得偵錯連線，而 launchBrowser 用 readDevToolsPort（兄弟副本不留直接讀檔）', from: 'devtools-port.test.mjs:68', msg: 'cdp-lib 的 makeBrowserSession.run 要經 start 取得偵錯連線' },
    { op: 'match', pat: /export const capturePng = async S => Buffer\.from\(\(await S\('Page\.captureScreenshot', \{ format: 'png' \}\)\)\.data, 'base64'\)/, why: '冒煙截圖前等滑頁停下來：沒有 pager 直接過；動畫跑完、will-change 拿掉才截；一直沒停算失敗', from: 'pager-raster.test.mjs:57', msg: 'capturePng 真的是呼叫 Page.captureScreenshot' },
  ],
  'relay/asn/scripts/fetch-wezterm.mjs': [
    { op: 'hasNot', pat: 'github.com/wezterm/wezterm', why: 'Windows 附的是本 repo 自建的 release（上游同版本＋#7706），不是上游官方網址', from: 'wezterm-bundle.test.mjs:31', msg: 'Windows 取檔不能再出現上游官方下載網址（不退回上游）', lf: true },
    { op: 'notMatch', pat: /ASN_SKIP_ATTEST|skipAttest/i, why: 'Windows 附的是本 repo 自建的 release（上游同版本＋#7706），不是上游官方網址', from: 'wezterm-bundle.test.mjs:32', msg: '不提供略過來源證明的開關', lf: true },
    { op: 'match', pat: /const rmTree = dir => fs\.rmSync\(dir, \{ recursive: true, force: true \}\)/, why: 'ASN_SKIP_WEZTERM：取檔腳本略過時清空 resources/wezterm；發版看到這個變數（任何值）就失敗，打包前還要核對 SOURCE.txt', from: 'wezterm-bundle.test.mjs:86', msg: 'rmTree 真的是整個資料夾砍掉', lf: true },
    { op: 'match', pat: /壓縮檔裡找不到/, why: 'mux-server 與其他檔同一個壓縮檔、同一份雜湊核對：腳本取它、來源說明列它、缺檔會明確報錯、建置占位也有它', from: 'wezterm-bundle.test.mjs:126', lf: true },
  ],
  'relay/asn/scripts/prep.mjs': [
    { op: 'notMatch', pat: /changelog\.(json|mjs)|parseChangelog/, why: '打包：prep.mjs 不再產生 vendor/changelog.*；畫面改從後台資料庫讀（#462），CHANGELOG.md 只給發版腳本用', from: 'changelog.test.mjs:110' },
  ],
  'relay/asn/scripts/release-android.mjs': [
    { op: 'match', pat: /debug\.keystore/, why: '自動更新只在自行安裝版：Rust 旗標、Gradle 管道、安裝權限、空殼分開；Play 版不含更新程式與安裝權限', from: 'android.test.mjs:269', lf: true },
    { op: 'notMatch', pat: /keytool|genkey|-genkeypair/, why: '自動更新只在自行安裝版：Rust 旗標、Gradle 管道、安裝權限、空殼分開；Play 版不含更新程式與安裝權限', from: 'android.test.mjs:269', msg: '不產生金鑰', lf: true },
  ],
  'relay/asn/scripts/release-ci.mjs': [
    { op: 'match', pat: /tauriBuildArgs\(path\.join\([^)]*\)\), \{ env: shippingEnv\(env\) \}\)/, why: '發版建置：tauri build 不帶 --features，環境變數設 ASN_SHIPPING_BUILD=1', from: 'hooks-proof.test.mjs:100', msg: 'tauri build 要用 shippingEnv', lf: true },
  ],
  'relay/asn/scripts/release-play.mjs': [
    { op: 'match', pat: /playVersionCode\(version, suffixFromArgs\(/, why: '守門：release-play 用 --config 帶 versionCode、不改 tauri.conf.json；要上傳時建置前先查、上傳時帶預期值', from: 'play-version.test.mjs:49', lf: true },
    { op: 'match', pat: /'--config', codeConf\]/, why: '守門：release-play 用 --config 帶 versionCode、不改 tauri.conf.json；要上傳時建置前先查、上傳時帶預期值', from: 'play-version.test.mjs:50', lf: true },
    { op: 'notMatch', pat: /writeFileSync\([^)]*tauri\.conf\.json/, why: '守門：release-play 用 --config 帶 versionCode、不改 tauri.conf.json；要上傳時建置前先查、上傳時帶預期值', from: 'play-version.test.mjs:51', msg: '不能改寫 tauri.conf.json', lf: true },
    { op: 'match', pat: /`--expect-code=\$\{versionCode\}`\]\)\n\} else/, why: '守門：release-play 用 --config 帶 versionCode、不改 tauri.conf.json；要上傳時建置前先查、上傳時帶預期值', from: 'play-version.test.mjs:54', msg: '上傳時帶預期的 versionCode', lf: true },
    { op: 'has', pat: "requireUploadKey(process.argv.slice(2), process.env)", why: 'release-play.mjs：硬擋在 keytool 與產生金鑰之前（至少命中 1 次）', from: 'release-play-key.test.mjs:36', lf: true },
  ],
  'relay/asn/scripts/release.mjs': [
    { op: 'match', pat: /TAURI_SIGNING_PRIVATE_KEY: keyFile/, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:151', msg: "只傳私鑰檔案路徑" },
    { op: 'notMatch', pat: /readFileSync\(keyFile/, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:152', msg: '腳本不讀私鑰內容' },
    { op: 'notMatch', pat: /console\.[a-z]+\([^)]*(PASSWORD|password)/, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:153', msg: '不印密碼' },
  ],
  'relay/asn/scripts/scenario-page.mjs': [
    { op: 'match', pat: /export const pagerSettleResult = async S => \{[\s\S]{0,200}evalValue\(S, pagerSettleSource\(\), true\)/, why: '冒煙截圖前等滑頁停下來：沒有 pager 直接過；動畫跑完、will-change 拿掉才截；一直沒停算失敗', from: 'pager-raster.test.mjs:59', msg: 'pagerSettleResult 真的是執行 pagerSettleSource' },
  ],
  'relay/asn/scripts/smoke-desk-term.mjs': [
    { op: 'match', pat: /askBtn\(\$\{JSON\.stringify\(PASTE_TEXT\.yes\)\}\)/, why: 'smoke 的多行檢查用共用的按鈕字（改字時 smoke 不會再找舊字）', from: 'term-compose-input.test.mjs:167', lf: true },
    { op: 'match', pat: /askBtn\(\$\{JSON\.stringify\(PASTE_TEXT\.no\)\}\)/, why: 'smoke 的多行檢查用共用的按鈕字（改字時 smoke 不會再找舊字）', from: 'term-compose-input.test.mjs:168', lf: true },
    { op: 'notMatch', pat: /askBtn\('貼上'\)/, why: 'smoke 的多行檢查用共用的按鈕字（改字時 smoke 不會再找舊字）', from: 'term-compose-input.test.mjs:169', lf: true },
  ],
  'relay/asn/scripts/smoke-input.mjs': [
    { op: 'match', pat: /Runtime\.addBinding', \{ name: '__smokeInput' \}/, why: '設備「⋯」小清單收起情境（0.2.22）：Aero、現代各一，8 台電腦；用真的滑鼠與按鍵（__smokeInput）；表達式語法正確', from: 'smoke-ui.test.mjs:446' },
    { op: 'match', pat: /Input\.dispatchMouseEvent/, why: '設備「⋯」小清單收起情境（0.2.22）：Aero、現代各一，8 台電腦；用真的滑鼠與按鍵（__smokeInput）；表達式語法正確', from: 'smoke-ui.test.mjs:446' },
  ],
  'relay/asn/scripts/smoke-ui.mjs': [
    { op: 'match', pat: /await pagerSettleResult\(S\)[\s\S]{0,400}await capturePng\(S\)/, why: '冒煙截圖前等滑頁停下來：沒有 pager 直接過；動畫跑完、will-change 拿掉才截；一直沒停算失敗', from: 'pager-raster.test.mjs:55', msg: '在截圖之前' },
    { op: 'match', pat: /if \(settleWhy\) problems\.push\(`截圖前：\$\{settleWhy\}`\)/, why: '冒煙截圖前等滑頁停下來：沒有 pager 直接過；動畫跑完、will-change 拿掉才截；一直沒停算失敗', from: 'pager-raster.test.mjs:60', msg: '沒停下來算失敗' },
    { op: 'match', pat: /await enableSmokePage\(S\)/, why: '設備「⋯」小清單收起情境（0.2.22）：Aero、現代各一，8 台電腦；用真的滑鼠與按鍵（__smokeInput）；表達式語法正確', from: 'smoke-ui.test.mjs:446' },
    { op: 'notMatch', pat: /sleep\(1000\)/, why: '#1974 冒煙腳本不再有固定 sleep(1000)／sleep(300)，改用等條件，且保留靜默窗收啟動後的例外', from: 'smoke-ui.test.mjs:499', lf: true },
    { op: 'notMatch', pat: /sleep\(300\)/, why: '#1974 冒煙腳本不再有固定 sleep(1000)／sleep(300)，改用等條件，且保留靜默窗收啟動後的例外', from: 'smoke-ui.test.mjs:500', lf: true },
    { op: 'match', pat: /waitUntil\(\{ scenario: sc\.name/, why: '#1974 冒煙腳本不再有固定 sleep(1000)／sleep(300)，改用等條件，且保留靜默窗收啟動後的例外', from: 'smoke-ui.test.mjs:501', lf: true },
    { op: 'match', pat: /await sleep\(quietMsFor\(sc\.name\)\)/, why: '#1974 冒煙腳本不再有固定 sleep(1000)／sleep(300)，改用等條件，且保留靜默窗收啟動後的例外', from: 'smoke-ui.test.mjs:502', lf: true },
  ],
}
