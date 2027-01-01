# 把信貼進終端時的畫面樣本（#8956，Grok）

給 `launch/typing` 的測試用。Grok 的閒置、忙碌、提問畫面用 `term-screens/` 原有的 grok-*.txt，不在這裡重放一份。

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

## Claude（#9015）

2027-01-01 在雲端 Linux 用 claude 2.1.358 取樣，tmux 窗格 80x24，`tmux capture-pane -e -p`（保留顏色碼），括號貼上，模型是本機假的。資料夾換成 `/home/me/proj`。下面寫的按鍵結果都實際按過。

| 檔案 | 狀態 | 判斷重點 |
|---|---|---|
| claude-idle.txt、claude-idle-manual.txt | 閒著，兩種權限模式 | 框是空的、下面看得到權限模式，可以打 |
| claude-pasted.txt | 閒著貼三行，還沒送 | 三行以內看得到全文 |
| claude-pasted-folded.txt | 閒著貼八行，還沒送 | 四行起收成「[Pasted text #1 +7 lines]」，加的是換行數；下面那行換成「paste again to expand」，看不到權限模式 |
| claude-pasted-one-line.txt | 閒著貼一行 801 字，還沒送 | 超過 800 字也收，沒有「+N lines」 |
| claude-scrolled.txt | 閒著貼一行 500 字，還沒送 | 不收但裝不下，上緣變成「↑ N more」，只看得到後半段 |
| claude-shell.txt | 開頭是「!」 | 變成執行指令的模式，不能打 |
| claude-busy.txt | 正在做，框是空的 | 下面多「esc to interrupt」 |
| claude-busy-folded.txt | 正在做，貼了八行還沒送 | 看不到權限模式，只能看上面的轉圈那一列 |
| claude-queued.txt | 正在做，送出後排在佇列 | 框裡是灰色提示字，可以再打下一封 |
| claude-permission.txt | 問能不能執行指令 | 整塊蓋住輸入框 |
| claude-permission-draft.txt | 同上，再貼八行 | 字進了輸入框，上面多一行「Send or clear your message to answer」。這時按 Enter 是送出信，不會按到核准；沒送或沒清掉之前，使用者也按不了權限框 |

短信結尾是反斜線時，Enter 是換行、信沒有送出。
