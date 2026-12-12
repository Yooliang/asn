use super::*;
use crate::bridge::procscan::{scan_excluding, ProcInfo};

fn windows() -> Vec<Window> {
    let mut a = Window::claude("T-甲", Some("busy".into()), "/home/u/proj", 11, 5_000, Some("sess-a".into()));
    a.partner_id = Some("p_aaaaaaaaaaaaaaaaaaaa".parse::<PartnerId>().unwrap());
    a.detail = Some("背景工作 2 件".into());
    a.context_pct = Some(42);
    let b = Window::claude("T-乙", Some("idle".into()), "/home/u/other", 12, 4_000, Some("sess-b".into()));
    vec![a, b]
}

fn procs() -> Vec<crate::bridge::procscan::ProcAgent> {
    let p = |pid| ProcInfo { pid, ppid: 0, exe: "claude".into(), cmdline: vec![], start_secs: Some(1_796_700_000), light: true };
    scan_excluding(&[p(4_000_000_001)], u32::MAX, &[])
}

fn 一般模式原本的組法(w: &[Window], procs: &[crate::bridge::procscan::ProcAgent], marks: &HashMap<PartnerId, u64>) -> Value {
    let body = with_active(roster_body_with_procs(w, Some("T-ASN"), json!({"profiles": []}), procs), w, marks);
    let mut body = with_legacy_env(body, vec!["IRORI_RELAY_ID".to_string()]);
    body["platform"] = json!(Some("windows"));
    body["launch_closed_reason"] = json!(Some("off"));
    body["remote_view"] = json!(true);
    body["remote_input"] = json!(false);
    body
}

fn 收件匣模式原本的組法(w: &[Window], procs: &[crate::bridge::procscan::ProcAgent]) -> Value {
    let mut body = roster_body_with_procs(w, None, Value::Null, procs);
    body["remote_view"] = Value::Bool(false);
    body["remote_input"] = Value::Bool(false);
    with_legacy_env(body, vec![])
}

#[test]
fn _2161_共用組法_一般模式與原本逐欄位相同() {
    let w = windows();
    let procs = procs();
    let marks: HashMap<PartnerId, u64> = [("p_aaaaaaaaaaaaaaaaaaaa".parse::<PartnerId>().unwrap(), 9_000u64)].into_iter().collect();
    let got = assemble_roster_body(RosterBodyParts {
        windows: &w,
        asn_window: Some("T-ASN"),
        launcher: json!({"profiles": []}),
        procs: &procs,
        active: Some(&marks),
        legacy_env: vec!["IRORI_RELAY_ID".to_string()],
        remote: Some((true, false)),
        meta: Some(UploadMeta { platform: Some("windows"), launch_closed_reason: Some("off") }),
    });
    assert_eq!(got, 一般模式原本的組法(&w, &procs, &marks));
    assert_eq!(got["agents"][0]["active_at"], json!(9_000));
    assert_eq!(got["platform"], json!("windows"));
    assert_eq!(got["launch_closed_reason"], json!("off"));
}

#[test]
fn _2161_共用組法_一般模式上傳的每個視窗條目都有活動時間() {
    let mut w = windows();
    let id_a = "p_aaaaaaaaaaaaaaaaaaaa".parse::<PartnerId>().unwrap();
    let id_b = "p_bbbbbbbbbbbbbbbbbbbb".parse::<PartnerId>().unwrap();
    w[1].partner_id = Some(id_b.clone());
    let marks: HashMap<PartnerId, u64> = [(id_a, 9_000u64), (id_b, 7_500u64)].into_iter().collect();
    let got = assemble_roster_body(RosterBodyParts {
        windows: &w,
        asn_window: Some("T-ASN"),
        launcher: json!({"profiles": []}),
        procs: &[],
        active: Some(&marks),
        legacy_env: vec![],
        remote: Some((true, true)),
        meta: Some(UploadMeta { platform: Some("windows"), launch_closed_reason: None }),
    });
    let agents = got["agents"].as_array().unwrap();
    assert!(agents.len() >= w.len(), "{got}");
    let stamps: Vec<&Value> = agents.iter().take(w.len()).map(|a| &a["active_at"]).collect();
    assert_eq!(stamps, vec![&json!(9_000), &json!(7_500)], "{got}");
}

#[test]
fn _2161_共用組法_收件匣模式的活動時間欄位不出現() {
    let w = windows();
    let got = assemble_roster_body(RosterBodyParts { windows: &w, asn_window: None, launcher: Value::Null, procs: &[], active: None, legacy_env: vec![], remote: None, meta: None });
    assert!(got["agents"].as_array().unwrap().iter().all(|a| a.get("active_at").is_none()), "{got}");
}

#[test]
fn _2161_共用組法_收件匣模式與原本逐欄位相同_不送平台與活動時間() {
    let w = windows();
    let procs = procs();
    let got = assemble_roster_body(RosterBodyParts {
        windows: &w,
        asn_window: None,
        launcher: Value::Null,
        procs: &procs,
        active: None,
        legacy_env: vec![],
        remote: Some((false, false)),
        meta: None,
    });
    assert_eq!(got, 收件匣模式原本的組法(&w, &procs));
    let mut keys: Vec<&str> = got.as_object().unwrap().keys().map(String::as_str).collect();
    keys.sort();
    assert_eq!(keys, vec!["agents", "launcher", "remote_input", "remote_view", "used_legacy_env"]);
}

#[test]
fn _2161_共用組法_沒給的欄位就不送_平台沒偵測到送空值() {
    let w = windows();
    let got = assemble_roster_body(RosterBodyParts { windows: &w, asn_window: None, launcher: Value::Null, procs: &[], active: None, legacy_env: vec![], remote: None, meta: Some(UploadMeta { platform: None, launch_closed_reason: None }) });
    assert!(got.get("remote_view").is_none() && got.get("remote_input").is_none(), "{got}");
    assert_eq!(got.get("platform"), Some(&Value::Null));
    assert_eq!(got.get("launch_closed_reason"), Some(&Value::Null));
}
