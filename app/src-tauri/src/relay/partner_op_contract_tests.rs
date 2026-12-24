//! 夥伴操作請求的「兩半接起來」守門（#2479）：畫面送出的內容與這層的 `build_partner_op_body` 要是同一個形狀。
//! 合約檔 app/test/fixtures/partner-op-request.json 記著畫面對各個動作實際送出的內容；畫面端 test/ui/partner-op-contract.test.mjs
//! 驗證 `buildOpRequest` 的輸出與它逐項一致，這裡把同一份內容逐項餵給 `build_partner_op_body`。任何一邊改了形狀，另一邊的測試就紅。
//! 兩半各自綠、接起來卻壞過：畫面改成只送夥伴代號，這層卻要求名字，電腦版與手機的所有夥伴操作都被擋在「視窗名字不對」。
use super::*;

const CONTRACT: &str = include_str!("../../../test/fixtures/partner-op-request.json");
const PID: &str = "p_2e72c0eb51db5e04bc3e";

fn contract_cases() -> Vec<Value> {
    let v: Value = serde_json::from_str(CONTRACT).expect("合約檔要是合法的 JSON");
    v["cases"].as_array().expect("合約檔要有 cases").clone()
}

#[test]
fn 夥伴操作合約_畫面送出的每一種內容這層都原樣收得下_代號帶得出去() {
    let cases = contract_cases();
    assert!(cases.len() >= PARTNER_OPS.len(), "合約案例太少：{}", cases.len());
    let mut ops_with_code: Vec<String> = Vec::new();
    for c in &cases {
        let label = c["label"].as_str().unwrap_or("?");
        let sent = &c["body"];
        let out = build_partner_op_body(sent).unwrap_or_else(|e| panic!("{label}：畫面送出的內容被這層擋下了：{e}"));
        assert_eq!(&out, sent, "{label}：這層不能多丟、也不能多加欄位");
        match sent.get("partner_id") {
            Some(pid) => {
                assert_eq!(out["partner_id"], *pid, "{label}：夥伴代號要帶到後台");
                assert!(out.get("name").is_none(), "{label}：有代號時畫面不送名字");
                ops_with_code.push(sent["op"].as_str().expect("合約案例要有 op").to_string());
            }
            None => assert!(out["name"].as_str().is_some_and(|s| !s.is_empty()), "{label}：沒有代號就要有條目名"),
        }
    }
    ops_with_code.sort();
    ops_with_code.dedup();
    let mut all: Vec<String> = PARTNER_OPS.iter().map(|s| s.to_string()).collect();
    all.sort();
    assert_eq!(ops_with_code, all, "每個動作都要有一筆有夥伴代號的合約案例");
    assert!(cases.iter().any(|c| c["body"].get("partner_id").is_none()), "合約要有一筆沒有代號、送條目名的案例（程式掃描出來的條目）");
}

#[test]
fn 夥伴操作_有夥伴代號就不必給名字_兩個都有就都帶() {
    let only = build_partner_op_body(&json!({ "node": "H", "partner_id": PID, "op": "close" })).unwrap();
    assert_eq!(only, json!({ "node": "H", "partner_id": PID, "op": "close" }));
    let both = build_partner_op_body(&json!({ "node": "H", "partner_id": PID, "name": "小文", "op": "close", "command": "calc.exe" })).unwrap();
    assert_eq!(both, json!({ "node": "H", "partner_id": PID, "name": "小文", "op": "close" }));
    for blank in [json!(null), json!("")] {
        let r = build_partner_op_body(&json!({ "node": "H", "partner_id": PID, "name": blank, "op": "info" })).unwrap();
        assert_eq!(r, json!({ "node": "H", "partner_id": PID, "op": "info" }), "名字空著等於沒給");
    }
    // 沒有代號：照舊只看名字（程式掃描出來的條目）；代號寫 null 或空字串等於沒給
    let named = json!({ "node": "H", "name": "小文", "op": "info" });
    assert_eq!(build_partner_op_body(&named).unwrap(), named);
    for none in [json!(null), json!("")] {
        assert_eq!(build_partner_op_body(&json!({ "node": "H", "partner_id": none, "name": "小文", "op": "info" })).unwrap(), named);
    }
}

#[test]
fn 夥伴操作_沒有代號也沒有名字_回白話錯誤() {
    let raws = [
        json!({ "node": "H", "op": "close" }),
        json!({ "node": "H", "partner_id": null, "name": null, "op": "close" }),
        json!({ "node": "H", "partner_id": "", "name": "", "op": "close" }),
    ];
    for raw in raws {
        assert_eq!(build_partner_op_body(&raw).unwrap_err(), "視窗名字不對", "{raw}");
    }
}

#[test]
fn 夥伴操作_代號格式不對_回白話錯誤_不丟掉也不退回用名字() {
    let bad_text = ["p_xyz", "P_2e72c0eb51db5e04bc3e", "p_2E72C0EB51DB5E04BC3E", "p_2e72c0eb51db5e04bc3", "p_2e72c0eb51db5e04bc3ea", " p_2e72c0eb51db5e04bc3e", "2e72c0eb51db5e04bc3e"];
    for bad in bad_text {
        // 名字是好的也一樣：代號帶了就一定要合格，不能悄悄改用名字認人
        let e = build_partner_op_body(&json!({ "node": "H", "partner_id": bad, "name": "小文", "op": "close" })).unwrap_err();
        assert_eq!(e, "夥伴編號格式不對", "{bad}");
        let e = build_partner_op_body(&json!({ "node": "H", "partner_id": bad, "op": "close" })).unwrap_err();
        assert_eq!(e, "夥伴編號格式不對", "{bad}");
    }
    for bad in [json!(5), json!(true), json!([PID]), json!({ "id": PID })] {
        let e = build_partner_op_body(&json!({ "node": "H", "partner_id": bad, "name": "小文", "op": "close" })).unwrap_err();
        assert_eq!(e, "夥伴編號格式不對", "{bad}");
    }
}

#[test]
fn 夥伴操作_有代號時其餘欄位的檢查照舊() {
    let bad = [
        json!({ "node": "H;x", "partner_id": PID, "op": "close" }),
        json!({ "node": "H", "partner_id": PID, "op": "kill" }),
        json!({ "node": "H", "partner_id": PID, "op": "rename" }),
        json!({ "node": "H", "partner_id": PID, "op": "rename", "new_name": "-rf" }),
        json!({ "node": "H", "partner_id": PID, "op": "model" }),
        json!({ "node": "H", "partner_id": PID, "op": "model", "model": "a b" }),
        json!({ "node": "H", "partner_id": PID, "op": "handover", "note": "字".repeat(1001) }),
        json!({ "node": "H", "partner_id": PID, "op": "handover", "note": 5 }),
        // 兩個都給時名字也要合格：不合格不能被悄悄丟掉
        json!({ "node": "H", "partner_id": PID, "name": "a\nb", "op": "close" }),
        json!({ "node": "H", "partner_id": PID, "name": "字".repeat(81), "op": "close" }),
        json!({ "node": "H", "partner_id": PID, "name": 5, "op": "close" }),
    ];
    for raw in bad {
        assert!(build_partner_op_body(&raw).is_err(), "{raw}");
    }
    assert_eq!(build_partner_op_body(&json!({ "node": "H", "partner_id": PID, "op": "rename" })).unwrap_err(), LAUNCH_NAME_HINT);
    assert_eq!(build_partner_op_body(&json!({ "node": "H", "partner_id": PID, "op": "kill" })).unwrap_err(), "不認得這個操作");
}

#[test]
fn _6995_切換模型的請求可以一起或只帶思考強度_這層只看格式_合不合法由那台電腦判斷() {
    let body = |extra: Value| {
        let mut v = json!({ "node": "H", "name": "小文", "op": "model" });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        build_partner_op_body(&v)
    };
    let kept = |extra: Value| {
        let v = body(extra).unwrap();
        (v.get("model").cloned(), v.get("effort").cloned())
    };
    assert_eq!(kept(json!({ "model": "opus", "effort": "high" })), (Some(json!("opus")), Some(json!("high"))));
    assert_eq!(kept(json!({ "effort": "ultra" })), (None, Some(json!("ultra"))));
    assert_eq!(kept(json!({ "effort": "max" })), (None, Some(json!("max"))));
    assert_eq!(kept(json!({ "model": "", "effort": "low" })), (None, Some(json!("low"))));
    assert_eq!(kept(json!({ "model": "opus", "effort": null })), (Some(json!("opus")), None));
    for bad in [json!({ "model": "opus", "effort": "HIGH" }), json!({ "effort": "a b" }), json!({ "effort": "x".repeat(17) }), json!({ "effort": 3 }), json!({ "model": "a b", "effort": "high" }), json!({ "effort": "" }), json!({})] {
        assert!(body(bad.clone()).is_err(), "{bad}");
    }
    let close = build_partner_op_body(&json!({ "node": "H", "name": "小文", "op": "close", "effort": "high" })).unwrap();
    assert!(close.get("effort").is_none());
}
