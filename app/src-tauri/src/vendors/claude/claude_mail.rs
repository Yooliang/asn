pub fn owner_ask_note() -> Option<&'static str> {
    Some("要請擁有者決定時，開一個分身（fork）去跳選項框，主視窗繼續做事；答案回來先確認前提沒變再照做，沒人按就結束分身。回覆擁有者一律用 asn_send 寄給他（事後的結果也是），不要只打在終端上。")
}
