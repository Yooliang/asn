# 終端畫面樣本（C1，0.2.1 讀畫面判斷用）

`wezterm cli get-text` 讀到的純文字畫面，給 C2（本機判斷）與 C3（Jev 判讀）當測試資料。

## 怎麼取的

- 2026-10-31 在工作機用 wezterm-mux-server（20240203-110809-5046fc22）開窗格取樣，窗格 80x24。
- claude 2.1.316、pi 1.4.0。
- 只在新建的暫存資料夾裡取，不讀正在跑的夥伴視窗。
- 檔名結尾是 `.synthetic.txt` 的不是真實畫面：重現不了的狀態（額度用完、登入失效），字串取自 claude 執行檔內嵌的文字。

## 入庫前已遮掉

網址參數、`sk-` 開頭的金鑰、星號遮罩與尾碼、32 字以上的長字串、email、`req_` 請求編號、使用者名稱（`<user>`）、pi 擴充顯示的個人狀態列（`<個人狀態列已遮>`）。

## 檔案

| 檔案 | 狀態 | 判斷重點 |
|---|---|---|
| claude-trust-folder.txt | 卡信任資料夾 | 「Quick safety check」「Yes, I trust this folder」；**預設選項是 No, exit** |
| claude-trust-folder-yes-selected.txt | 同上，游標移到 Yes | 代答前核對游標位置用 |
| claude-external-imports.txt | 卡「允許 CLAUDE.md 匯入資料夾外的檔」 | claude 2.1.352，80x24，由鹹酥雞在做 #5058 時實機取樣（#5128），全文抄自議題；路徑是取樣用的暫存資料夾。「Allow external CLAUDE.md file imports?」，兩個選項沒有編號：**預設選項是 No, disable external imports**；只通知、不代答 |
| claude-firstrun-theme.txt | 第一次執行：選主題 | 「Choose the text style」 |
| ../claude-2.1.358/first-run-theme.txt、first-run-theme-short.txt | 同上，2.1.358（110x44、60x20） | 視窗矮的時候「Let's get started.」會捲出去，改看頁尾「enter to continue」 |
| ../claude-2.1.358/first-run-notes.txt | 第一次執行：安全說明 | 「Security notes:」開頭，最後一行「Press Enter to continue」 |
| ../claude-2.1.358/theme-command.txt | 自己打 `/theme` | 標題一樣，但沒有「Let's get started.」，頁尾是「enter to select」：不算第一次執行 |
| ../claude-2.1.358/mcp-one.txt、mcp-many.txt | 專案附的 `.mcp.json`：一個、兩個以上 | 一個是單選，**預設選項是不用**；兩個以上是勾選式，**預設全勾** |
| ../claude-2.1.358/api-key.txt | 環境變數有 `ANTHROPIC_API_KEY` | 沒有編號，預設選 No；金鑰是假的 |
| ../claude-2.1.358/settings-error.txt | 專案的 `.claude/settings.json` 寫錯 | 有編號，預設第 1 項 |
| ../claude-2.1.358/bypass-warning.txt | 卡略過權限警告（2.1.358 真畫面） | 兩個選項沒有編號 |
| claude-login-method.txt | 未登入：選登入方式 | 「Select login method」 |
| claude-login-method-2.1.346.txt | 未登入：選登入方式（2.1.346 實機，含上方文字藝術橫幅；DGX 獨立設定資料夾取樣） | 「Select login method」、第 1 項「Claude account with subscription · Individual, Team, or Enterprise」 |
| claude-login-expired.synthetic.txt | 登入失效（合成） | 「Please run /login」 |
| claude-usage-limit.synthetic.txt | 額度用完（合成） | 「You've hit your limit · resets」 |
| claude-limit-menu.real.txt | 額度用完後的選單（**依 11-14 截圖逐字轉錄**，#1512） | 標題「What do you want to do?」、「Stop and wait for limit to reset」「Wait here, then continue automatically at …」、頁尾「Enter to confirm」；付費的「Switch to usage credits」排第 3 |
| claude-limit-menu-paid-first.synthetic.txt | 同上，付費選項排在前面（合成） | 認字不認編號：手機給第 3、4 項 |
| claude-limit-menu-auto-armed.synthetic.txt | 同上，已設好自動繼續（合成） | 沒有「Wait here」→ 需要人工確認、不給按鈕 |
| claude-idle-auto-mode.txt | 閒置（auto 模式） | 空輸入框＋狀態列 |
| claude-idle-manual-mode.txt | 閒置（manual 模式） | 狀態列「manual mode on」 |
| claude-running.txt | 執行中 | 「✻ …」動態字樣、沒有「done」 |
| claude-permission-bash.txt | 卡權限詢問 | 「Do you want to proceed?」＋編號選項 |
| claude-idle-after-reply.txt | 回完一輪後閒置 | 「✻ … · done」 |
| pi-trust-folder.txt | 卡信任資料夾 | 「Trust project folder?」；**預設選項是 Trust**（跟 claude 相反） |
| pi-idle.txt | 閒置（已登入） | 底部模型列 |
| pi-idle-no-auth.txt | 閒置（沒有設定，第一次執行） | 同上，模型是預設值 |
| pi-error-401-invalid-key.txt | 金鑰無效 | 「Error: … (401)」「invalid_api_key」 |
| pi-error-400-credit-low.txt | 帳戶額度不足 | 「Error: 400」「credit balance is too low」 |
| pi-crash-verbatim-cwd.txt | 啟動就當掉（#601） | 「Error: ENOENT … mkdir」、Node 堆疊 |

## 新版權限框頁尾（#3279，2026-12-10）

| 檔案 | 狀態 | 判斷重點 |
|---|---|---|
| claude-permission-tab-footer.txt | 權限詢問，指令太長被收起來（**依 12-10 手機截圖轉錄版面，指令內容換成示意**） | 頁尾以「Tab to amend」開頭、沒有「Esc to cancel」；「↑76 more lines」箭頭後沒有空格 |

## 還缺

- claude 卡額度、登入失效的真實畫面（遇到時再補，同名去掉 `.synthetic`）。
- pi 的權限詢問、執行中動態字樣（這次的請求很快就回錯誤，沒有取到）。
- gemini：由 w02/Gemini 協助蒐集。codex 見下面 #6424。
- 認不出的問句選單（有編號、選項上方是問句）的實機正例：卡住提示測試的正例還是合成的（#5058）；外部匯入確認框沒編號、不通知，另追（#5128）。

## 第二批（todo-next-162，2026-11-03）

工作機、claude 2.1.317、窗格 80x24。這台已登入，也接受過略過權限警告，所以**不等於乾淨機器**。遮罩方式同上。

| 檔案 | 狀態 |
|---|---|
| claude-permission-write.txt | 權限詢問：寫檔 |
| claude-permission-webfetch.txt | 權限詢問：讀網頁 |
| claude-plan-approval.txt | 計畫確認 |
| claude-ask-user-question.txt | AskUserQuestion |
| claude-auto-mode-teach.txt | auto 模式的說明選單，下方還有輸入框 |
| claude-lookalike-model-text.txt | 內容長得像提示，實際上是閒置 |
| claude-lookalike-tool-output.txt | 同上，內容來自工具輸出 |
| claude-bypass-warning.synthetic.txt | 第一次略過權限的警告：**未實測**，字串取自執行檔，排版是推測的 |

## #1445 加的

- `claude-permission-long-bash.txt`：2026-11-14 在測試用的電腦上，用全新的空資料夾開一次性的 claude 2.1.323（pywinpty＋pyte 讀畫面，窗格 120x45）。
  - 讓它跑一條 90 行的 `python -c`（只有 print）。權限框跳出來就按 Esc 拒絕，沒有執行。
  - 權限框裡的指令照原樣全部列出，沒有「… +N lines」這種收起記號。框比畫面高，所以頂端的實線不在畫面裡。
  - 內容只有 print 文字，沒有需要遮掉的東西。第一行開頭的 `u` 是捲動殘留，照原樣保留。

## #1799 加的（合成，貼近真實排版）

回覆裡有編號清單和表格、對話區有使用者提問的回顯：選單偵測的誤報反例。個人資訊已不含。

| 檔案 | 狀態 | 判斷重點 |
|---|---|---|
| claude-1799-reply-list-table-no-input.synthetic.txt | 回覆含編號清單＋表格，底部看不到輸入框（被捲出） | 不是選單；回顯 `❯ 提問` 不算選單游標 |
| claude-1799-echo-numbered-no-input.synthetic.txt | 回顯本身是 `❯ 1. …`，底部看不到輸入框 | 不是選單；游標後面接 ● 回覆 |
| claude-1799-reply-list-table-idle.synthetic.txt | 同上，輸入框與狀態列都在 | 不是選單（舊程式本來就對，當護欄） |

## #2335 加的

| 檔案 | 內容 | 預期 |
|---|---|---|
| claude-limit-weekly-subagents.synthetic.txt | 週額度用完後面接子代理的結束通知再到輸入框。**合成**：「You've hit your weekly limit」兩行照單號逐字，其餘依單號描述補的 | 判成額度用完（只標狀態、不給按鈕） |
| claude-limit-weekly.real.txt | 擁有者 11-25 的實機畫面，照截圖抄寫（#2343 的留言；個人內容、代號、請求編號已遮掉，右邊裁掉的地方用「…」）：額度行是工具呼叫底下的第二個 `⎿`，和輸入框之間隔著「Waiting for 1 background agent」與子代理失敗那一段 | 判成額度用完（只標狀態、不給按鈕） |

## #2256 加的

| 檔案 | 內容 | 預期 |
|---|---|---|
| claude-permission-scrolled-more-lines.txt | 擁有者截圖逐字抄：長指令的權限框被捲動，標題捲出畫面；有安全提示（左邊框「│ 」）、虛線分隔、選項只有 Yes／No；選項下方有 `↑ 10 more lines`；頁尾 `Esc to cancel · Tab to amend · ctrl+x ctrl+k twice to stop background agents`；最底實線右邊帶視窗名 | 判成 Permission、不完整（手機只給拒絕）。檔案是 LF，測試用 `.replace("\r\n", "\n")` 讀，LF／CRLF 都能處理 |

## #5034 加的、#5058 換成實機

自己打開的選擇清單：卡住提示不該通知的反例。這兩張的取樣方式跟開頭那段不同，以這裡為準：2026-12-18 在雲端 Linux 用 claude 2.1.352、tmux 窗格 80x24 取樣（`tmux capture-pane -p`），設定資料夾是新建的暫存資料夾，登入用假的 API 金鑰（只開選單、不送請求），所以選型號清單看得到價格，訂閱帳號的版面沒有價格那幾行。

- 翻紀錄清單裡的三段對話，是取樣前自己放進暫存資料夾的示意對話；搜尋框下面那行 `ccwork` 是取樣用的暫存資料夾名稱。
- 兩張最上面是先前指令留下的回顯（`/model` 的 Kept model、`/resume` 的 Resume cancelled），照原畫面保留。
- 完整型號與價格遮成 `<型號>`、`<價格>`，選項上的廠牌名照留；遮掉後字數變了，折行位置照原畫面。

| 檔案 | 內容 | 預期 |
|---|---|---|
| claude-model-picker.txt | 打 `/model` 開的選型號清單：有編號、有游標，選項說明會折行；選項上方最近一行有字的是說明句、不是問句；選項下方另有一行調整思考深度 | 不通知（認不出的選單只在選項上方那一行是問句時才算；拿掉這條會紅的就是這張） |
| claude-resume-picker.txt | 打 `/resume` 開的翻紀錄清單：沒有編號，每段對話兩行、中間空一行，游標在對話標題上；上方有搜尋框 | 不通知（沒有編號、相鄰的選項樣子行不到兩行，認不成選單） |

## #7801 加的

2026-12-24 在雲端 Linux 用 claude 2.1.358、120x40 的 WezTerm 窗格取樣（`wezterm cli get-text`），對面是本機的假模型，題目是取樣前自己寫的示意內容。只留最下面那個框，計畫檔的檔名換成 `<plan>`。

| 檔案 | 內容 | 預期 |
|---|---|---|
| claude-ask-multi-submit.txt | 只有一題多選：選項和最底下那行說明中間多一行空白 | 「Submit」獨立一顆，要打字那一列不給按鈕 |
| claude-ask-multi-next.txt | 兩題裡的第二題多選，游標停在要打字那一列；送出的位置寫「Next」 | 「Next」獨立一顆 |
| claude-ask-long-question.txt | 題目折行、分兩段，每行左邊有一條直線 | 手機看得到整題，不帶直線 |
| claude-plan-approval-short.txt | 計畫核准：問句只剩「Would you like to proceed?」，最底下多「esc to cancel」 | 認成計畫核准，兩個同意都要按住 |

## #6424 加的：Codex

2026-12-24 在雲端 Linux 用真的 Codex 取樣：0.180.0，另一張 0.154.0。tmux 窗格 80x24（`tmux capture-pane -p`），設定資料夾是新建的，模型指到本機一支假的，所以畫面、選項、核准流程都是真的，回覆文字是取樣用的示意內容。啟動參數照 ASN 開 Codex 視窗的寫法（`-s workspace-write -a on-request`）。路徑裡的使用者名稱已遮掉。

| 檔案 | 狀態 | 判斷重點 |
|---|---|---|
| codex-approve-command.txt | 卡指令核准 | 「Would you like to run the following command?」、三個選項、頁尾「Press enter to confirm or esc to cancel」；第 3 項是「No, and tell Codex what to do differently」 |
| codex-approve-command-long.txt | 卡指令核准，指令折成兩行 | 同上 |
| codex-approve-edit.txt | 卡改檔核准 | 「Would you like to make the following edits?」，第 2 項是「don't ask again for these files」 |
| codex-approve-new-file.txt | 卡新增檔案核准 | 同上 |
| codex-approve-command-0.154.txt | 0.154.0 的指令核准 | 跟 0.180.0 的問句、選項、頁尾一字不差 |
| codex-running.txt | 執行中 | 「Working (3s • esc to interrupt)」 |
| codex-lookalike-numbered-reply.txt | 閒置，回覆裡有編號清單又以問句結尾 | 不是核准 |
| codex-lookalike-quote-reply.txt | 閒置，回覆裡有 `>`、`› 1.` 開頭的行 | 不是核准：沒有頁尾那一句，而且輸入框在 |

選第 3 項或按 Esc，這一輪就中斷，回到輸入框。要告訴 Codex 怎麼改，是接著在輸入框打字送出。

## #5035 加的：Grok

2026-12-24 在雲端 Linux 用官方的 Grok 1.0.116 取樣（npm `@xai-official/grok`）。tmux 窗格 80x24，`--permission-mode default`，模型指到本機一支假的：畫面、選項、按鍵都是真的，回覆文字是取樣用的示意內容。路徑裡的使用者名稱已遮掉。

| 檔案 | 狀態 | 判斷重點 |
|---|---|---|
| grok-approve-command.txt | 卡指令核准 | 每一行前面有「┃」，選項是「2 (●) Yes, proceed」，頁尾有「Tab:next option」。按數字馬上送出，不用 Enter |
| grok-approve-command-second.txt | 同上，游標在第二項 | 「(●)」換行 |
| grok-approve-edit.txt | 卡改檔核准 | 游標預設在「3 (●) Yes」 |
| grok-ask-options.txt | 問使用者，單選 | 選項是「1 (○) …」，頁尾有「Tab:next answer」；「z」是自己打字 |
| grok-ask-first-of-two.txt | 一次問兩題的第一題 | 按數字後換下一題 |
| grok-ask-wrapped.txt | 選項太長被截短 | 說明尾端是「…」 |
| grok-ask-multi.txt | 可以複選 | 「[ ]」，按數字只是打勾，要再按 Enter |
| grok-busy.txt | 處理中 | 「[stop]」、「Ctrl+c:cancel」。核准畫面也有這兩個字，所以要先看是不是提問 |
| grok-idle.txt | 閒置 | 空的輸入框 |
| grok-idle-suggestion.txt | 閒置，輸入框裡有淡色的建議 | 純文字看起來像使用者打的字，要看頁尾有沒有「accept suggestion」、沒有「Enter:send」 |
| grok-typed.txt | 使用者打了字還沒送 | 頁尾有「Enter:send」 |
| grok-lookalike-numbered-reply.txt | 閒置，回覆有編號清單又以問句結尾 | 不是提問 |
| grok-after-reject.txt | 剛拒絕完 | 「Turn cancelled because a permission was denied」，已經回到輸入框 |

輸入框的建議是 Grok 每回完一句就會出現的，所以閒置時最常看到的是 grok-idle-suggestion.txt 那一種。

## #8956 加的：把信貼進 Grok 終端

2026-12-30 在雲端 Linux 用官方的 Grok 1.0.122 取樣。tmux 窗格，括號貼上，模型一樣是本機假的，下面寫的按鍵結果都實際按過。路徑裡的使用者名稱已遮掉。

| 檔案 | 窗格 | 狀態 | 判斷重點 |
|---|---|---|---|
| grok-pasted.txt | 80x24 | 閒著貼三行，還沒送 | 三行以內不會收，輸入框每一行兩邊都有「│」 |
| grok-pasted-folded.txt | 80x24 | 閒著貼四行，還沒送 | 四行起收成「[Pasted: 4 lines]」，上面多一個預覽框，最下面那個框才是輸入框 |
| grok-busy-folded.txt | 80x24 | 忙碌中貼四行，還沒送 | 「[stop]」那一列在預覽框和輸入框中間，頁尾是「Enter:queue」 |
| grok-busy-pasted.txt | 100x34 | 忙碌中貼兩行，還沒送 | 同上，沒有預覽框 |
| grok-queued.txt | 100x34 | 忙碌中送出，排在佇列 | 頁尾是「Enter:send now」，再按一次 Enter 會插隊 |
| grok-queued-tool.txt | 100x34 | 跑指令時排在佇列 | 再按一次 Enter 會把指令丟到背景、立刻送出 |
| grok-pick-file.txt | 100x34 | 結尾是「@a」，資料夾裡有 a.txt | 輸入框正上方多一塊清單。頁尾還是「Enter:send」，不能看頁尾：這時按 Enter 是選檔，信沒送出 |
| grok-pick-command.txt | 80x24 | 最後一行是「/exit」 | 一樣是上方多一塊清單 |
| grok-ask-typed.txt | 100x34 | 問使用者時貼了字 | 字進了「自己打字」那一格，頁尾變成「Enter:submit」 |
| grok-trust.txt | 100x34 | 問信不信任資料夾 | 整頁沒有輸入框 |
| grok-home-narrow.txt | 60x20 | 剛開，還沒講過話 | 頁尾是登入方式和版本 |
| grok-narrow-suggestion.txt | 60x20 | 閒置，輸入框裡有灰字建議（保留顏色碼） | 窄視窗的頁尾只剩「Ctrl+x:shortcuts」，要看字是不是斜體 |
| grok-narrow-typed.txt | 60x20 | 使用者打了字（保留顏色碼） | 頁尾和上一張一樣，字不是斜體 |
| grok-busy-narrow.txt | 60x20 | 忙碌中貼四行 | 頁尾看不出忙，只能看「[stop]」那一列 |

grok-asn-*.txt 這七張是同一天、同一版 Grok，在 ASN 用的終端服務（wezterm-mux-server，80x24）裡取的，用的就是 ASN 讀畫面的那一道指令，保留顏色碼、去掉行尾的歸位字元：asn-home 剛開、asn-suggestion 灰字建議、asn-pasted-folded 貼四行、asn-busy-folded 忙碌中貼四行、asn-queued 排在佇列、asn-pick-command 指令清單、asn-approve 卡指令核准。跟 tmux 取的差在兩處：快捷鍵寫成「Ctrl+.:shortcuts」；每段樣式前面多一個切換字集的碼（ESC、左括號、B），沒整組去掉會在字中間留下 B。

輸入框裝不下就捲動，只看得到後半段：80x24、60x20 大約 200 到 300 個中文字之間開始捲。程式取 100 字，留給更窄的視窗。
