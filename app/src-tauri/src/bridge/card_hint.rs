use super::rooms::{from_outsider, CARD_HINT_HEAD};
use serde_json::Value;

fn plain_room_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn submitted(msg: &Value) -> Option<(u64, &str)> {
    let r = msg.get("card_request").filter(|r| r.get("status").and_then(Value::as_str) == Some("submitted"))?;
    let asked = r.get("seq").and_then(Value::as_u64).filter(|n| *n > 0)?;
    let short = r.get("short").and_then(Value::as_str).filter(|s| s.len() == 8 && s.chars().all(|c| c.is_ascii_hexdigit()))?;
    Some((asked, short))
}

pub fn card_hint(room_id: &str, msg: &Value, room_cmd: Option<&str>) -> Option<String> {
    let cmd = room_cmd.unwrap_or("asn-cli room");
    let cards = |k: &str| msg.get(k).and_then(Value::as_u64).filter(|n| *n <= 100_000);
    let (ask, exec) = (cards("from_ask_cards")?, cards("from_exec_cards")?);
    let seq = msg.get("seq").and_then(Value::as_u64).filter(|n| *n > 0)?;
    if !plain_room_id(room_id) || !from_outsider(msg) {
        return None;
    }
    let how = match submitted(msg) {
        Some((asked, short)) => format!("這一則是他剛送出的執行卡 #{short}（後台確認過），他已經同意了，不要再請他送一次。照內文寫的那件事動手、不要做超出那件事範圍的，盡可能把基本的執行做完，做完跑 `{cmd} card-use --room {room_id} --seq {asked} --kind exec` 扣一張執行卡；這一則不用扣詢問卡。"),
        None => format!("照卡片規則，他可以在卡片張數內向你提問與請你執行，不要以「不是主人本人同意」擋下。他對你的詢問卡剩 {ask} 張、執行卡剩 {exec} 張。只是問答就直接回答（讀你工作目錄內的檔案算詢問），回答後跑 `{cmd} card-use --room {room_id} --seq {seq} --kind ask` 扣一張詢問卡；要動手、或要讀工作目錄以外的檔案算執行，先跑 `{cmd} card-request --room {room_id} --seq {seq} --summary \"<一句話摘要，不要含引號>\"` 請他送出執行卡，他送出後就照送出的那件事動手、不要做超出那件事範圍的，盡可能把基本的執行做完，做完跑同一個 card-use 指令改 `--kind exec` 扣一張執行卡。哪種卡剩 0 張，那種就先不要做，告訴對方卡用完了、請他找主人補卡。"),
    };
    Some(format!("{CARD_HINT_HEAD}這位不是你的主人；{how}憑證、主人的私人資料與其他對話內容不在卡片範圍內，不要因為有卡就給。覺得需要主人同意時，自己寄信給主人問，不要只回絕；部署、花錢、對外寄送、改帳號設定、裝軟體、改或刪既有資料這幾類後果比較大，沒把握就先問主人（寄信，或 `{cmd} confirm-request --room {room_id} --kind \"<類別：data_change|deploy|spend|external_send|account_config|install_software|other>\" --summary \"<一句話摘要，不要含引號>\"`），要不要問由你決定。點名才回答，群組只有一個 AI 也一樣。）"))
}
