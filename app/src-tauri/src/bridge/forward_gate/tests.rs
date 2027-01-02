use super::*;

const A: &str = "00000000-0000-0000-0000-00000000000a";
const B: &str = "00000000-0000-0000-0000-00000000000b";

#[test]
fn 內文比對_相同_只差換行空白_不同_沒有原文各記各的_不含內文() {
    let secret = "機密內文-不可進記錄";
    let original = format!("抬頭 id={A}\n{secret}\n結尾");
    assert_eq!(body_compare_line(A, Some(&original), &original), format!("forward-body id={A} result=same sent=20 got=20").replace("sent=20 got=20", &format!("sent={0} got={0}", original.chars().count())));
    let crlf = format!("{}\r\n", original.replace('\n', "\r\n"));
    assert!(body_compare_line(A, Some(&original), &crlf).contains("result=whitespace"));
    // 結尾多一行：開頭全相同、結尾 0
    let extra = format!("{original}\n多打的一行");
    let n = original.chars().count();
    let line = body_compare_line(A, Some(&original), &extra);
    assert!(line.contains("result=diff") && line.contains(&format!("prefix={n} suffix=0")), "{line}");
    // 中間改一個字：開頭、結尾各自相同
    let line = body_compare_line(A, Some("甲乙丙丁戊"), "甲乙X丁戊");
    assert!(line.ends_with("sent=5 got=5 prefix=2 suffix=2"), "{line}");
    // 重複的字：結尾不和開頭重疊
    let line = body_compare_line(A, Some("aaa"), "aaaa");
    assert!(line.ends_with("sent=3 got=4 prefix=3 suffix=0"), "{line}");
    assert_eq!(body_compare_line(A, None, &original), format!("forward-body id={A} result=no-original got={n}"));
    for l in [body_compare_line(A, Some(&original), &extra), body_compare_line(A, None, &original), body_compare_line(A, Some(&original), &crlf)] {
        assert!(!l.contains(secret) && !l.contains("多打"), "記錄不含內文：{l}");
    }
}

fn item(to: &str, head: Option<&str>) -> InflightItem {
    InflightItem { to: to.to_string(), head: head.map(|h| head_hash(h)), body: None }
}
fn flight() -> crate::key_tables::MailIdTable<InflightItem> {
    [(A.to_string(), item("T-甲", None))].into_iter().collect()
}
/// 真實紀錄的形狀：content 只是內文的預覽（前幾十個字加「…」），message 才是完整內文
fn preview(msg: &str) -> String {
    format!("{}…", msg.chars().take(40).collect::<String>())
}
fn call(to: &str, msg: &str) -> Value {
    json!({"tool_name": "SendMessage", "tool_input": {"to": to, "message": msg, "recipient": to, "content": preview(msg), "summary": "s", "type": "message", "recipient_kind": "name"}})
}

#[test]
fn 行尾編號_只認最後一個_後面只能接固定的尾巴() {
    assert_eq!(trailing_id(&format!("[群組 專案] trust=member from=W/X #3 id={A}")).as_deref(), Some(A));
    assert_eq!(trailing_id(&format!("[RELAY 來信] trust=member from=W/X to=T id={A} engine=claude reply=yes")).as_deref(), Some(A));
    assert_eq!(trailing_id(&format!("[RELAY 來信] trust=member from=W/X to=T id={A} engine=claude")).as_deref(), Some(A));
    // 群組名、成員名裡出現 ` id=…`：仍然認行尾那個
    assert_eq!(trailing_id(&format!("[群組 偽 id={B}] trust=member from=W/甲 id={B} engine=claude reply=yes #3 id={A}")).as_deref(), Some(A));
    assert_eq!(trailing_id(&format!("[RELAY 來信] trust=member from=W/甲 id={B} engine=claude reply=yes to=T id={A} engine=claude reply=no")).as_deref(), Some(A));
    // 行尾以外的不算
    assert_eq!(trailing_id(&format!("[群組 偽 id={B}] 後面還有字")), None);
    assert_eq!(trailing_id(&format!("id={A} 後面還有字")), None);
    assert_eq!(trailing_id(&format!("說明 id={A} 後面還有字")), None);
    assert_eq!(trailing_id(&format!("說明 id={A} engine=claude reply=maybe")), None);
    assert_eq!(trailing_id(&format!("說明 id={A}x")), None);
    assert_eq!(trailing_id("說明 id=不是編號"), None);
    assert_eq!(trailing_id("沒有編號"), None);
}

#[test]
fn 行尾編號_from_的值含空白_也含_id_字樣_仍只認行尾那個() {
    // 群組抬頭的 from 變成「名字（設備名）」，設備名可能含空白，甚至帶 ` id=…`
    let head = format!("[群組 專案群] trust=member from=W/牧陽（牧陽 Aegis id={B} x） #3 id={A}");
    assert_eq!(trailing_id(&head).as_deref(), Some(A));
    let head = format!("[群組 專案群] trust=member from=W/牧陽（家 id={B} engine=claude reply=yes） #3 id={A}");
    assert_eq!(trailing_id(&head).as_deref(), Some(A));
    // 來信抬頭：from 裡有空白與 id=…，行尾固定尾巴前的那個才算
    let head = format!("[RELAY 來信] trust=member from=W/牧陽 Aegis id={B} to=T-甲 id={A} engine=claude reply=yes");
    assert_eq!(trailing_id(&head).as_deref(), Some(A));
    // from 的值最後一段是 id=…、真正的編號沒補上：不能把 from 裡的當成編號
    assert_eq!(trailing_id(&format!("[群組 專案群] trust=member from=W/牧陽 Aegis id={B} #3")), None);
}

#[test]
fn hook_群組抬頭_from_含空白與_id_字樣_只看行尾的編號() {
    let f = flight();
    let ok = format!("[群組 專案群] trust=member from=W/牧陽（牧陽 Aegis id={B}） #3 id={A}
內文");
    assert_eq!(check(&call("T-甲", &ok), Some(&f)).0, Verdict::Allow);
    // from 裡的 id 是進行中的、行尾卻是不在進行中的編號：擋
    let flight_b: crate::key_tables::MailIdTable<InflightItem> = [(B.to_string(), item("T-乙", None))].into_iter().collect();
    assert!(matches!(check(&call("T-乙", &ok), Some(&flight_b)).0, Verdict::Deny(_)), "from 裡的 id 不算");
    // 行尾編號對、收件人錯：照樣擋
    assert!(matches!(check(&call("T-丙", &ok), Some(&f)).0, Verdict::Deny(ref r) if r.starts_with("收件人應為 T-甲")));
}

#[test]
fn 抬頭指紋_去掉行尾空白與_cr_其餘逐字() {
    assert_eq!(head_hash("標題 id=x"), head_hash("標題 id=x  \r"));
    assert_ne!(head_hash("標題 id=x"), head_hash(" 標題 id=x"));
    assert_ne!(head_hash("標題 id=x"), head_hash("標題 id=y"));
    assert_eq!(head_hash("").len(), 64);
}

#[test]
fn 補編號_已有就不動_沒有就補在第一行行尾() {
    let head = format!("[RELAY 來信] trust=member from=W/X to=T id={A} engine=claude reply=yes");
    let t = format!("{head}\n內文");
    assert_eq!(ensure_head_id(&t, A), t);
    assert_eq!(ensure_head_id("[群組 專案] #3\n內文", A), format!("[群組 專案] #3 id={A}\n內文"));
    assert_eq!(ensure_head_id("一行而已", A), format!("一行而已 id={A}"));
    assert_eq!(ensure_head_id("標題\r\n內文", A), format!("標題 id={A}\r\n內文"));
    // 行尾是別的編號：補上自己的
    assert_eq!(ensure_head_id(&format!("提醒 id={B}\n內文"), A), format!("提醒 id={B} id={A}\n內文"));
    // 補完一定認得出來
    assert_eq!(trailing_id(first_line(&ensure_head_id("[群組 專案 id=x] #3\n內文", A))).as_deref(), Some(A));
}

#[test]
fn hook_相符放行_收件人不符或編號不在進行中就擋() {
    let m = format!("[群組 專案] #3 id={A}\n內文");
    let f = flight();
    assert_eq!(check(&call("T-甲", &m), Some(&f)).0, Verdict::Allow);
    let (v, log) = check(&call("T-乙", &m), Some(&f));
    assert!(matches!(v, Verdict::Deny(ref r) if r.starts_with("收件人應為 T-甲，你填的是 T-乙")));
    assert!(log.contains("expected=T-甲") && !log.contains("內文"));
    assert!(matches!(check(&call("T-甲", &format!("x id={B}")), Some(&f)).0, Verdict::Deny(_)), "編號不在進行中");
    assert!(matches!(check(&call("T-甲", &m), None).0, Verdict::Deny(_)), "沒有 inflight 檔");
    assert!(matches!(check(&call("T-甲", "沒有編號的訊息"), Some(&f)).0, Verdict::Deny(_)));
    // 行尾以外的編號不算：群組名、成員名裡帶了進行中的編號，行尾卻是別的
    assert!(matches!(check(&call("T-甲", &format!("[群組 id={A}] 說明 id={B}")), Some(&f)).0, Verdict::Deny(_)));
    assert!(matches!(check(&call("T-甲", &format!("[群組 id={A}] 後面還有字")), Some(&f)).0, Verdict::Deny(_)));
    // 不是 SendMessage：不管
    assert_eq!(check(&json!({"tool_name": "ListAgents", "tool_input": {}}), Some(&f)).0, Verdict::Allow);
}

#[test]
fn hook_recipient_有出現就必須和_to_一致_content_是預覽不看() {
    let long = format!("[群組 專案群] trust=member from=W/政策（擁有者的家用機） 這是一段很長很長很長很長很長很長很長的抬頭後面還有 #3 id={A}\n{}", "內文".repeat(300));
    let f = flight();
    // 真實形狀：content 是預覽加「…」、message 是完整內文：放行
    let c = call("T-甲", &long);
    assert_ne!(c["tool_input"]["content"], c["tool_input"]["message"]);
    assert_eq!(check(&c, Some(&f)).0, Verdict::Allow);
    // content 寫什麼都不影響
    let mut c2 = call("T-甲", &long);
    c2["tool_input"]["content"] = json!("完全不相干的字");
    assert_eq!(check(&c2, Some(&f)).0, Verdict::Allow);
    // recipient 和 to 不一致：擋
    let mut c3 = call("T-甲", &long);
    c3["tool_input"]["recipient"] = json!("T-乙");
    assert!(matches!(check(&c3, Some(&f)).0, Verdict::Deny(_)));
    // 兩個欄位都沒出現：只看 to 和 message
    let c4 = json!({"tool_name": "SendMessage", "tool_input": {"to": "T-甲", "message": long}});
    assert_eq!(check(&c4, Some(&f)).0, Verdict::Allow);
}

#[test]
fn hook_核對抬頭_第一行要和橋送出的一樣_第二行以後不比_行尾空白與_cr_不算差異() {
    let head = format!("[群組 專案群] trust=member from=W/政策 #3 id={A}");
    let f: crate::key_tables::MailIdTable<InflightItem> = [(A.to_string(), item("T-甲", Some(&head)))].into_iter().collect();
    assert_eq!(check(&call("T-甲", &format!("{head}\n內文")), Some(&f)).0, Verdict::Allow);
    assert_eq!(check(&call("T-甲", &format!("{head}\n完全不同的內文")), Some(&f)).0, Verdict::Allow, "第二行以後不比");
    assert_eq!(check(&call("T-甲", &format!("{head}\r\n內文")), Some(&f)).0, Verdict::Allow, "行尾 \\r");
    assert_eq!(check(&call("T-甲", &format!("{head}  \n內文")), Some(&f)).0, Verdict::Allow, "行尾空白");
    // 第一行被動過（哪怕編號和收件人都對）：擋
    let (v, log) = check(&call("T-甲", &format!("{}\n內文", head.replace("#3", "#4"))), Some(&f));
    assert!(matches!(v, Verdict::Deny(ref r) if r.contains("抬頭")), "{v:?}");
    assert!(log.contains("head mismatch"));
    assert!(matches!(check(&call("T-甲", &format!(" {head}\n內文")), Some(&f)).0, Verdict::Deny(_)), "行首空白算差異");
    // 舊格式的檔（沒有指紋）：不比對
    assert_eq!(check(&call("T-甲", "x id=00000000-0000-0000-0000-00000000000a"), Some(&flight())).0, Verdict::Allow);
}

#[test]
fn hook_讀不到_inflight_檔_理由與編號不在進行中分開寫() {
    let m = format!("x id={A}");
    let (v, log) = check(&call("T-甲", &m), None);
    assert!(matches!(v, Verdict::Deny(ref r) if r.contains("暫時讀不到")));
    assert!(log.contains("inflight file unreadable"));
    let (v, log) = check(&call("T-甲", &format!("x id={B}")), Some(&flight()));
    assert!(matches!(v, Verdict::Deny(ref r) if r.contains("不在進行中")));
    assert!(log.contains("not in flight"));
}

#[test]
fn run_hook_第一次讀不到會再讀一次_檔案剛好出現就放行() {
    let d = tempfile::tempdir().unwrap();
    let m = format!("x id={A}");
    let input = call("T-甲", &m).to_string();
    // 一直讀不到：擋，理由是暫時讀不到
    let (out, log) = run_hook(d.path(), &input);
    assert!(out.unwrap().contains("暫時讀不到") && log.contains("unreadable"));
    // 不是轉交就不用等
    let other = json!({ "tool_name": "Bash", "tool_input": {} }).to_string();
    let (out, _) = run_hook_with(d.path(), &other, || panic!("不是 SendMessage 不用再讀一次"));
    assert_eq!(out, None);
    // 再讀之前檔案出現：放行
    let (out, log) = run_hook_with(d.path(), &input, || write_inflight(d.path(), &[(A.to_string(), "T-甲".to_string(), None)]).unwrap());
    assert_eq!(out, None, "{log}");
}

#[test]
fn 橋寫的送給_worker_的第一行都有編號_提醒類沒有編號的原文也能放行() {
    // 任何用途的訊息（群組摘要、提醒、說明）經 ensure_head_id 補上編號後，只要編號在進行中且對象對就放行
    let f = flight();
    for raw in ["（收發室提醒）你還沒回覆", "（收發室）額度用完期間群組 專案群 有 3 則沒有轉交", "[群組 專案] #2\n內文"] {
        let m = ensure_head_id(raw, A);
        assert_eq!(check(&call("T-甲", &m), Some(&f)).0, Verdict::Allow, "{raw}");
    }
}

#[test]
fn 外框_只拿開頭結尾的外框與前後空白_內文一字不動() {
    assert_eq!(strip_frame("<<<MAIL\n甲\n乙\nMAIL>>>"), "甲\n乙");
    assert_eq!(strip_frame("  \n<<<MAIL  \r\n甲\r\n乙\r\nMAIL>>>  \n"), "甲\r\n乙");
    assert_eq!(strip_frame("<<<MAIL\n甲"), "甲", "只有開頭外框");
    // 只拿外框那一行和緊鄰的一個換行：內文第一行的行首空白、最後一行的行尾空白、空行都不動
    assert_eq!(strip_frame("<<<MAIL\n  甲\nMAIL>>>"), "  甲");
    assert_eq!(strip_frame("<<<MAIL\n甲  \nMAIL>>>"), "甲  ");
    assert_eq!(strip_frame("<<<MAIL\n\n甲\n\nMAIL>>>"), "\n甲\n");
    assert_eq!(strip_frame("<<<MAIL\r\n\t甲\r\n乙 \r\nMAIL>>>"), "\t甲\r\n乙 ");
    assert_eq!(strip_frame("<<<MAIL\n  甲"), "  甲", "只有開頭外框：後面不動");
    assert_eq!(strip_frame("  甲 \nMAIL>>>"), "  甲 ", "只有結尾外框：前面不動");
    assert_eq!(strip_frame("甲\nMAIL>>>"), "甲", "只有結尾外框");
    assert_eq!(strip_frame("沒有外框"), "沒有外框");
    // 沒有外框：連前後空白都不動
    for raw in ["  沒有外框  \n", " 行首空白\n內文\n", "\n\n內文\r\n", ""] {
        assert_eq!(strip_frame(raw), raw);
    }
    // 結尾疊兩層 MAIL>>> 只拿一層；只有開頭外框、MAIL>>> 在中間都不誤拿
    assert_eq!(strip_frame("甲\nMAIL>>>\nMAIL>>>"), "甲\nMAIL>>>");
    assert_eq!(strip_frame("<<<MAIL\n甲\nMAIL>>>\n乙"), "甲\nMAIL>>>\n乙");
    // 內文裡的字樣不是外框：中間那行與不是單獨一行的都不動
    assert_eq!(strip_frame("甲\nMAIL>>>\n乙"), "甲\nMAIL>>>\n乙");
    assert_eq!(strip_frame("<<<MAIL 後面還有字\n甲"), "<<<MAIL 後面還有字\n甲");
    // 只拿一層
    assert_eq!(strip_frame("<<<MAIL\n<<<MAIL\n甲\nMAIL>>>\nMAIL>>>"), "<<<MAIL\n甲\nMAIL>>>");
}

#[test]
fn 外框_模型把外框帶進訊息_閘門放行_換成橋存的原文() {
    let head = format!("[RELAY 來信] trust=member from=W/甲 to=T-甲 id={A} engine=claude reply=yes");
    let original = format!("{head}\n假資料內文\n第二行");
    let d = tempfile::tempdir().unwrap();
    let bodies = HashMap::from([(MailId::from(A), body_hash(&original))]);
    write_inflight_with(d.path(), &[(A.to_string(), "T-甲".to_string(), Some(head_hash(&head)))], &bodies).unwrap();
    write_body(d.path(), A, &original).unwrap();
    for framed in [format!("<<<MAIL\n{original}\nMAIL>>>"), format!("<<<MAIL\n{head}\n（模型改過的內文）"), format!("\n<<<MAIL\r\n{original}\r\nMAIL>>>\n\n")] {
        let (out, log) = run_hook(d.path(), &call("T-甲", &framed).to_string());
        let v: Value = serde_json::from_str(&out.unwrap_or_else(|| panic!("應該換上原文：{log}"))).unwrap();
        assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "allow", "{log}");
        // 放出去的是橋存的原文：沒有外框、也不是模型送來的字
        assert_eq!(v["hookSpecificOutput"]["updatedInput"]["message"], original.as_str());
    }
    // 沒帶外框的老樣子照舊
    let (out, _) = run_hook(d.path(), &call("T-甲", &original).to_string());
    assert_eq!(serde_json::from_str::<Value>(&out.unwrap()).unwrap()["hookSpecificOutput"]["updatedInput"]["message"], original.as_str());
}

#[test]
fn 外框_不換原文的模式_帶外框也放行_抬頭照樣比對() {
    let head = format!("[群組 專案群] trust=member from=W/政策 #3 id={A}");
    let f: crate::key_tables::MailIdTable<InflightItem> = [(A.to_string(), item("T-甲", Some(&head)))].into_iter().collect();
    assert_eq!(check(&call("T-甲", &format!("<<<MAIL\n{head}\n內文\nMAIL>>>")), Some(&f)).0, Verdict::Strip(format!("{head}\n內文")));
    // 外框拿掉之後抬頭不一樣：照擋
    let (v, _) = check(&call("T-甲", &format!("<<<MAIL\n{}\n內文\nMAIL>>>", head.replace("#3", "#4"))), Some(&f));
    assert!(matches!(v, Verdict::Deny(ref r) if r.contains("抬頭")), "{v:?}");
}

#[test]
fn 外框_不換原文的模式_放出去的內容不含外框_內文逐字不變() {
    let head = format!("[RELAY 來信] trust=member from=W/甲 to=T-甲 id={A} engine=claude reply=yes");
    let body = format!("{head}\n假資料內文  行尾兩空白  \n\n  縮排的行\n含 MAIL>>> 字樣但不是單獨一行 MAIL>>> 的行\n最後一行");
    let d = tempfile::tempdir().unwrap();
    // EXACT 關：inflight 沒有 body 欄位
    write_inflight(d.path(), &[(A.to_string(), "T-甲".to_string(), Some(head_hash(&head)))]).unwrap();
    let body2 = format!("{head}\n  縮排的第二行\n\n\n\t定位字元開頭\n    最後一行也有縮排");
    for framed in [format!("<<<MAIL\n{body}\nMAIL>>>"), format!("\n  <<<MAIL\r\n{body}\r\nMAIL>>>  \n"), format!(" \t<<<MAIL \n{body2}\n  MAIL>>> \n\n")] {
        let body = if framed.contains("縮排的第二行") { body2.clone() } else { body.clone() };
        let (out, log) = run_hook(d.path(), &call("T-甲", &framed).to_string());
        let v: Value = serde_json::from_str(&out.unwrap_or_else(|| panic!("帶外框要換成去外框的內容：{log}"))).unwrap();
        assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "allow", "{log}");
        let sent = v["hookSpecificOutput"]["updatedInput"]["message"].as_str().unwrap();
        assert!(!sent.starts_with("<<<MAIL") && !sent.ends_with("MAIL>>>"), "{sent}");
        assert_eq!(sent, body, "內文逐字不變");
        assert_eq!(v["hookSpecificOutput"]["updatedInput"]["to"], "T-甲", "其他欄位保留");
    }
    // 沒帶外框：什麼都不印、不改
    assert_eq!(run_hook(d.path(), &call("T-甲", &body).to_string()).0, None);
}

#[test]
fn 外框_同一輪先送帶外框的再送不帶外框的_兩種模式兩封都放行_內容都正確() {
    const C: &str = "00000000-0000-0000-0000-00000000000c";
    const D: &str = "00000000-0000-0000-0000-00000000000d";
    let mk = |id: &str| format!("[RELAY 來信] trust=member from=W/甲 to=T-甲 id={id} engine=claude reply=yes");
    let orig = |id: &str| format!("{}\n假資料內文 {id}\n第二行", mk(id));
    let d = tempfile::tempdir().unwrap();
    // A、B 走原文替換（EXACT 開）；C、D 不換原文（EXACT 關）
    let items: Vec<(String, String, Option<String>)> = [A, B, C, D].iter().map(|i| (i.to_string(), "T-甲".to_string(), Some(head_hash(&mk(i))))).collect();
    let bodies: HashMap<MailId, String> = [A, B].iter().map(|i| (MailId::from(*i), body_hash(&orig(i)))).collect();
    write_inflight_with(d.path(), &items, &bodies).unwrap();
    for i in [A, B] {
        write_body(d.path(), i, &orig(i)).unwrap();
    }
    let run = |m: String| run_hook(d.path(), &call("T-甲", &m).to_string()).0.map(|o| serde_json::from_str::<Value>(&o).unwrap());
    let msg_of = |v: &Value| v["hookSpecificOutput"]["updatedInput"]["message"].as_str().unwrap().to_string();
    // 換原文：先帶外框、再不帶外框，放出去的都是橋存的原文
    let v = run(format!("<<<MAIL\n{}\nMAIL>>>", orig(A))).expect("A 要放行並換原文");
    assert_eq!(msg_of(&v), orig(A));
    let v = run(orig(B)).expect("B 要放行並換原文");
    assert_eq!(msg_of(&v), orig(B));
    // 不換原文：帶外框的去外框放出，不帶外框的什麼都不印（照原樣放行）
    let v = run(format!("<<<MAIL\n{}\nMAIL>>>", orig(C))).expect("C 要去外框");
    assert_eq!(msg_of(&v), orig(C));
    assert_eq!(run(orig(D)), None, "D 不帶外框：放行且不改");
}

#[test]
fn 外框_判斷用的字串和放行時實際送出的字串必須一致() {
    let head = format!("[群組 專案群] trust=member from=W/政策 #3 id={A}");
    let body = format!("{head}\n內文");
    let f: crate::key_tables::MailIdTable<InflightItem> = [(A.to_string(), item("T-甲", Some(&head)))].into_iter().collect();
    // 有外框：判斷的是拿掉外框後的內容，放行時送出的也是它
    for framed in [format!("<<<MAIL\n{body}\nMAIL>>>"), format!("\n  <<<MAIL\r\n{body}\r\nMAIL>>>  \n"), format!("<<<MAIL\n{body}")] {
        let (v, _) = check(&call("T-甲", &framed), Some(&f));
        assert_eq!(v, Verdict::Strip(body.clone()), "{framed:?}");
        assert_eq!(strip_frame(&framed), body);
    }
    // 沒有外框：判斷的是原文，放行時送出的也是原文（一個字不動）
    let g: crate::key_tables::MailIdTable<InflightItem> = [(A.to_string(), item("T-甲", None))].into_iter().collect();
    for raw in [body.clone(), format!("{body}\n"), format!(" 前面有空白 id={A}\n內文")] {
        assert_eq!(strip_frame(&raw), raw, "判斷用的字串就是原文");
        assert_eq!(check(&call("T-甲", &raw), Some(&g)).0, Verdict::Allow, "{raw:?}");
    }
    let d = tempfile::tempdir().unwrap();
    write_inflight(d.path(), &[(A.to_string(), "T-甲".to_string(), None)]).unwrap();
    assert_eq!(run_hook(d.path(), &call("T-甲", &format!(" 前面有空白 id={A}\n內文")).to_string()).0, None, "沒外框：不改寫");
    // 有外框、但內文第一行自己有行首空白：空白保留，閘門照擋（和沒外框時一樣）
    let lead = format!("  {body}");
    for framed in [format!("<<<MAIL\n{lead}\nMAIL>>>"), format!("\n <<<MAIL\r\n{lead}\r\nMAIL>>> \n")] {
        assert_eq!(strip_frame(&framed), lead, "行首空白要保留");
        assert!(matches!(check(&call("T-甲", &framed), Some(&f)).0, Verdict::Deny(_)), "{framed:?}");
    }
    assert!(matches!(check(&call("T-甲", &lead), Some(&f)).0, Verdict::Deny(_)), "沒外框、行首有空白：一樣擋");
    // 有抬頭指紋時，行首空白（沒外框）照擋，不會因為判斷前被 trim 而放行
    assert!(matches!(check(&call("T-甲", &format!(" {body}")), Some(&f)).0, Verdict::Deny(_)));
    assert!(matches!(check(&call("T-甲", &format!("\n{body}")), Some(&f)).0, Verdict::Deny(_)));
}

#[test]
fn 外框_message_只有外框_中間空白或沒有東西_要擋下_理由講清楚() {
    let f = flight();
    for m in ["<<<MAIL\nMAIL>>>", "<<<MAIL\n\nMAIL>>>", "<<<MAIL\n   \n  MAIL>>>\n", "  <<<MAIL\r\nMAIL>>>  ", "", "  \n "] {
        let (v, log) = check(&call("T-甲", m), Some(&f));
        let Verdict::Deny(r) = v else { panic!("{m:?} 應該擋：{v:?}") };
        assert!(r.contains("message 是空的，或只有 <<<MAIL／MAIL>>> 外框而中間沒有內容"), "{m:?} → {r}");
        assert!(!r.contains("原樣") && log.contains("no trailing id"), "{r} / {log}");
    }
}

#[test]
fn 外框_拿掉之後第一行還是沒有編號_照樣擋_理由講清楚錯在哪_不再說原樣() {
    let f = flight();
    let deny = |m: &str| match check(&call("T-甲", m), Some(&f)) {
        (Verdict::Deny(r), log) => (r, log),
        other => panic!("應該擋：{other:?}"),
    };
    // 拿掉外框後第一行沒有編號：理由說明已去掉外框、行尾仍沒編號
    let (r, log) = deny("<<<MAIL\n[RELAY 來信] 沒有編號\n內文\nMAIL>>>");
    assert!(r.contains("已去掉") && r.contains("沒有轉交編號"), "{r}");
    assert!(log.contains("no trailing id"));
    // 外框疊兩層：第一行還是 <<<MAIL，直接說不可以
    let (r, log) = deny(&format!("<<<MAIL\n<<<MAIL\n[RELAY 來信] id={A}\nMAIL>>>\nMAIL>>>"));
    assert!(r.contains("第一行不可以是 <<<MAIL，請去掉外框"), "{r}");
    assert!(log.contains("framed"));
    // 把橋接指令標頭也帶進來
    let (r, _) = deny(&format!("[BRIDGE-FORWARD nonce=n id={A} to=T-甲]\n<<<MAIL\n[RELAY 來信] id={A}\nMAIL>>>"));
    assert!(r.contains("[BRIDGE-FORWARD") && r.contains("中間的內容"), "{r}");
    // 沒有外框也沒有編號
    let (r, _) = deny("隨便寫的訊息");
    assert!(r.contains("行尾沒有轉交編號") && r.contains("第一行是 [RELAY 來信]"), "{r}");
    // 所有退回理由都不能叫模型「原樣重試」
    for why in [r, deny("<<<MAIL\n甲\nMAIL>>>").0, deny("<<<MAIL\n<<<MAIL\n甲").0] {
        assert!(!why.contains("原樣"), "{why}");
    }
    // 其他原因也各自具體
    let m = format!("x id={A}");
    for why in [
        match check(&call("T-乙", &m), Some(&f)).0 { Verdict::Deny(r) => r, v => panic!("{v:?}") },
        match check(&call("T-甲", &m), None).0 { Verdict::Deny(r) => r, v => panic!("{v:?}") },
        match check(&call("T-甲", &format!("x id={B}")), Some(&f)).0 { Verdict::Deny(r) => r, v => panic!("{v:?}") },
        match check(&json!({"tool_name": "SendMessage", "tool_input": {"to": "T-甲"}}), Some(&f)).0 { Verdict::Deny(r) => r, v => panic!("{v:?}") },
    ] {
        assert!(!why.contains("原樣") && !why.contains("依橋接指令"), "{why}");
    }
}

#[test]
fn inflight_檔_寫了讀得回來_run_hook_deny_輸出符合官方格式() {
    let d = tempfile::tempdir().unwrap();
    write_inflight(d.path(), &[(A.to_string(), "T-甲".to_string(), None)]).unwrap();
    assert_eq!(read_inflight(d.path()).unwrap().get(A), Some(&item("T-甲", None)));
    let m = format!("x id={A}");
    let (out, _) = run_hook(d.path(), &call("T-乙", &m).to_string());
    let v: Value = serde_json::from_str(&out.unwrap()).unwrap();
    assert_eq!(v["hookSpecificOutput"]["hookEventName"], "PreToolUse");
    assert_eq!(v["hookSpecificOutput"]["permissionDecision"], "deny");
    assert_eq!(v["hookSpecificOutput"]["permissionDecisionReason"], "收件人應為 T-甲，你填的是 T-乙：請把 to 改成 T-甲 再送");
    assert_eq!(run_hook(d.path(), &call("T-甲", &m).to_string()).0, None, "放行＝什麼都不印");
    assert_eq!(run_hook(d.path(), "不是 json").0, None);
    append_gate_log(d.path(), 5, "allow id=x");
    assert!(std::fs::read_to_string(d.path().join(GATE_LOG_FILE)).unwrap().contains("5 allow id=x"));
}

#[test]
fn _2484_收件人是_uds_位址時原樣比對_差一個字都擋() {
    let addr = r"uds:\\.\pipe\LOCAL\cc-msg 甲";
    let f: crate::key_tables::MailIdTable<InflightItem> = [(A.to_string(), item(addr, None))].into_iter().collect();
    let m = format!("[群組 專案] #3 id={A}\n內文");
    assert_eq!(check(&call(addr, &m), Some(&f)).0, Verdict::Allow, "反斜線路徑原樣相同：放行");
    for near in [addr.replace(' ', "\u{3000}"), addr.replace("uds:", "UDS:"), addr.replace("LOCAL", "local"), format!("{addr} ")] {
        assert!(matches!(check(&call(&near, &m), Some(&f)).0, Verdict::Deny(_)), "只差一點也不算同一個收件人：{near:?}");
    }
}

fn framed() -> String {
    crate::bridge::mail::frame::sample("本人的信")
}

const FRAMED_ID: &str = "11111111-2222-3333-4444-555555555555";

#[test]
fn _9005_新格式的信_編號和抬頭讀整段標頭_不另外補編號() {
    let text = framed();
    assert_eq!(letter_id(&text).as_deref(), Some(FRAMED_ID));
    assert_eq!(ensure_head_id(&text, FRAMED_ID), text);
    let head = letter_head(&text);
    assert!(head.starts_with("[ASN_HEAD]\n") && head.ends_with("\n[ASN_HEAD_END]") && !head.contains("第一行"), "{head}");
    let old = format!("[RELAY 來信] trust=member from=W/甲 to=T-甲 id={A} engine=claude reply=yes  \r\n內文");
    assert_eq!((letter_id(&old).as_deref(), letter_head(&old).as_str()), (Some(A), first_line(&old)));
}

#[test]
fn _9005_hook_新格式_標頭任何一行被改就擋_內文不看_編號不在進行中也擋() {
    let text = framed();
    let hash = head_hash(&letter_head(&text));
    let flight: crate::key_tables::MailIdTable<InflightItem> = [(FRAMED_ID.to_string(), InflightItem { to: "T-甲".into(), head: Some(hash), body: None })].into_iter().collect();
    let verdict = |msg: &str| check(&call("T-甲", msg), Some(&flight)).0;
    assert_eq!(verdict(&text), Verdict::Allow);
    assert_eq!(verdict(&format!("<<<MAIL\n{text}\nMAIL>>>")), Verdict::Strip(text.clone()));
    assert_eq!(verdict(&text.replace('\n', "  \r\n")), Verdict::Allow, "行尾空白和換行種類不算");
    assert_eq!(verdict(&text.replace("第三行", "改過")), Verdict::Allow, "內文由整封核對管");
    for (from, to) in [("信任等級：owner", "信任等級：member"), ("收件人：T-甲\n", ""), ("回信位址：u:3cda66252c34", "回信位址：W/乙")] {
        let Verdict::Deny(why) = verdict(&text.replacen(from, to, 1)) else { panic!("{from}") };
        assert_eq!(classify_deny(&why), Some(DenyKind::HeadMismatch), "{why}");
    }
    let Verdict::Deny(why) = verdict(&text.replacen(&format!("信件編號：{FRAMED_ID}\n"), "", 1)) else { panic!() };
    assert_eq!(classify_deny(&why), Some(DenyKind::NoId), "{why}");
    assert!(why.contains("[ASN_HEAD]") && why.contains("信件編號："), "{why}");
    let Verdict::Deny(why) = verdict(&text.replacen(FRAMED_ID, B, 1)) else { panic!() };
    assert_eq!(classify_deny(&why), Some(DenyKind::NotInFlight), "{why}");
}

#[test]
fn _9005_整封核對_新格式的內文被改也擋() {
    let dir = tempfile::tempdir().unwrap();
    let text = framed();
    write_full(dir.path(), FRAMED_ID, &text).unwrap();
    let gate = |msg: &str| full_check::gate(dir.path(), &call("T-甲", msg), Verdict::Allow, String::new()).0;
    assert_eq!(gate(&text), Verdict::Allow);
    let Verdict::Deny(why) = gate(&text.replace("第三行", "改過")) else { panic!() };
    assert_eq!(classify_deny(&why), Some(DenyKind::BodyMismatch));
}
