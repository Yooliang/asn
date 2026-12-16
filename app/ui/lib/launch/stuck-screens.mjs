// 此檔由 src-tauri/src/launch/screen_catalog.rs 產出，不要手改（#1813）。
// 新增或修改畫面種類：改 Rust 的清單，再執行 ASN_REGEN_SCREENS=1 cargo test --lib screen_catalog 重產；
// 不一致時 Rust 測試會紅。內文的 {name} 換成夥伴名。
export const STUCK_SCREENS = [
  { code: "permission", label: "等你回答：權限", notice: { title: "夥伴在等你回答", body: "「{name}」在等你同意一項操作，請打開它的終端確認。" }, hint: "它在等你同意一項操作：直接在下面的畫面按數字鍵回答。", terminal: null, confirm: null },
  { code: "trust", label: "等你回答：信任資料夾", notice: { title: "夥伴在等你回答", body: "「{name}」在問要不要信任這個資料夾，請打開它的終端確認。" }, hint: "它在問要不要信任這個資料夾：直接在下面的畫面回答。", terminal: "卡在「是否信任這個資料夾」，打開終端選「Yes, I trust this folder」", confirm: { question: "Quick safety check", yes: "Yes, I trust this folder", no: "No, exit" } },
  { code: "bypass_warning", label: "卡在略過權限警告", notice: { title: "夥伴在等你確認", body: "「{name}」第一次開啟，要你同意它的權限設定，請打開它的終端確認。" }, hint: "它在等你確認權限設定：直接在下面的畫面回答。", terminal: "卡在「是否同意略過權限模式」，打開終端看清楚警告後自己選「Yes, I accept」（不同意選「No, exit」）", confirm: { question: "Bypass Permissions mode", yes: "Yes, I accept", no: "No, exit" } },
  { code: "login", label: "需要登入", notice: { title: "夥伴需要登入", body: "「{name}」需要登入才能繼續，請打開它的終端登入。" }, hint: null, terminal: null, confirm: null },
  { code: "usage_limit", label: "額度用完", notice: { title: "夥伴的額度用完了", body: "「{name}」的額度用完了，要等額度恢復才能繼續。" }, hint: null, terminal: null, confirm: null },
  { code: "usage_menu", label: "額度用完：等你選", notice: { title: "夥伴的額度用完了", body: "「{name}」的額度用完了，在問接下來要怎麼做，請到它的對話或終端選。" }, hint: "它的額度用完了，在問接下來要怎麼做：直接在下面的畫面選。", terminal: null, confirm: null },
  { code: "other_account", label: "等你回答：換帳號", notice: { title: "夥伴在等你回答", body: "「{name}」在問換了帳號之後要不要接著這段對話，請到它的對話或終端選。" }, hint: "它在問換了帳號之後要不要接著這段對話：直接在下面的畫面選。", terminal: null, confirm: null },
  { code: "plan_approval", label: "等你回答：計畫", notice: { title: "夥伴在等你回答", body: "「{name}」寫好計畫，在問要不要開始做，請到它的對話或終端選。" }, hint: "它寫好計畫，在問要不要開始做：直接在下面的畫面選。", terminal: null, confirm: null },
  { code: "question", label: "等你回答：問題", notice: { title: "夥伴在問你問題", body: "「{name}」在等你選一個答案，請打開它的終端回答。" }, hint: null, terminal: null, confirm: null },
  { code: "question_view", label: "等你回答：問題", notice: { title: "夥伴在問你問題", body: "「{name}」在等你選答案，請打開它的終端回答。" }, hint: null, terminal: null, confirm: null },
  { code: "attention", label: "需要人工確認", notice: null, hint: null, terminal: null, confirm: null },
  { code: "switch_model", label: "等你回答：切換模型", notice: { title: "夥伴在等你回答", body: "「{name}」在問要不要切換模型，請到它的對話或終端選。" }, hint: "它在問要不要切換模型：直接在下面的畫面選。", terminal: null, confirm: null },
  { code: "held_message", label: "等你確認：外來訊息", notice: { title: "夥伴收到外來訊息", body: "「{name}」收到一則外來訊息，等你決定要不要放行。" }, hint: "它收到一則外來訊息，在等你決定要不要放行：請用跳出的提示框，或到它自己的終端處理；這裡打的字不會送出。", terminal: null, confirm: null },
  { code: "unknown", label: "停在一個認不得的畫面，要打開來看才知道。", notice: null, hint: null, terminal: null, confirm: null },
  { code: "blank", label: "終端還沒出現畫面，可能還在啟動。", notice: null, hint: null, terminal: null, confirm: null },
  { code: "no_window", label: "那台的終端服務裡找不到這位夥伴的終端，可能已經結束了。", notice: null, hint: null, terminal: null, confirm: null },
  { code: "read_failed", label: "那台暫時讀不到這位夥伴終端的畫面。", notice: null, hint: null, terminal: null, confirm: null },
]
