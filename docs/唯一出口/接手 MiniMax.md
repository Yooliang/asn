# 接手別的終端開的 MiniMax：分得出是哪一段對話、沒在忙、開得起來才關掉原本的，用同一段對話開成背景夥伴（#9237）

## 唯一出口
`app/src-tauri/src/bridge/partner_ops/minimax_adopt_ops.rs` 的 `execute_minimax_adopt`；找對話、看忙不忙在 `app/src-tauri/src/bridge/engines/minimax_adopt.rs`；問對話清單是 `app/src-tauri/src/agent_tools/acp_login.rs` 的 `mcode_talks`；畫面的條件在 `app/ui/lib/partner/partner-ops.mjs` 的 `isAdoptableToBg`

## 怎麼用
同一個資料夾還有別的 `mcode`、開起來以後有零段或多段對話更新過，都不猜、不關。檢查與關掉走〈接手前的檢查與關掉〉，開起來走〈用現成的對話開背景夥伴〉；之後別家也要接手成背景夥伴，用那兩份，不另寫。

## 守門測試
`app/src-tauri/src/bridge/partner_ops/tests/minimax_adopt_9237.rs`、`app/test/ui/minimax-adopt-9237.test.mjs`（只測行為，沒有擋別處另寫）

## 還沒收斂的副本
「同資料夾、開起來以後更新過的唯一一段」這條規則，`app/src-tauri/src/bridge/engines/pi_adopt.rs` 的 `resolve` 另有一份（讀的是檔案，不是清單）
