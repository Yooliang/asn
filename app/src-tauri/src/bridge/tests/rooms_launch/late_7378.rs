use super::late_3815::{drain, launch, lharness, lharness_with, LateEnv, LH, PID};
use super::*;

const FILE: &str = "launch-late.json";
const WAIT: std::time::Duration = std::time::Duration::from_millis(800);

fn first() -> Value {
    json!({"partner_id": PID, "first_message": "幫我看一下"})
}

fn results_ok(p: &LH) -> Vec<String> {
    results(&p.h).iter().filter(|r| r["status"] == "ok").map(|r| r["detail"].as_str().unwrap().to_string()).collect()
}

fn saved(p: &LH) -> Option<String> {
    std::fs::read_to_string(p.h.work.path().join(FILE)).ok()
}

fn put(p: &LH, text: &str) {
    std::fs::write(p.h.work.path().join(FILE), text).unwrap();
}

fn reopened(p: &LH) -> (Arc<Launcher>, UnboundedReceiver<Launched>, Arc<LateEnv>) {
    let env = Arc::new(LateEnv { base: p.env.base.clone(), late: Mutex::new(None), asked: Mutex::new(vec![]) });
    let relay = Arc::new(Relay::new(p.h.fr.url.clone(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let names: Arc<dyn Fn() -> Option<Vec<String>> + Send + Sync> = Arc::new(|| Some(vec![]));
    let (l, rx) = Launcher::new_with(relay, p.h.core.log.clone(), p.h.work.path().to_path_buf(), env.clone(), names, (100, 300, 20));
    l.resume_late();
    (l, rx, env)
}

#[tokio::test]
async fn _7378_等確認時重開_再按確認_第一句話送一次_之後再重開也不重送() {
    let mut p = lharness(true).await;
    launch(&mut p, "T-重1", first()).await;
    p.rx.close();
    let (_l, mut rx, env) = reopened(&p);
    tokio::time::sleep(WAIT).await;
    assert!(drain(&mut rx).is_empty(), "還沒按確認不送");
    *env.late.lock().unwrap() = Some(false);
    *p.env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(WAIT).await;
    let sent = drain(&mut rx);
    assert_eq!(sent.len(), 1, "重開前那份等待不能也送一次");
    assert_eq!((sent[0].first_message.as_deref(), sent[0].name.as_str(), sent[0].partner_id.as_deref()), (Some("幫我看一下"), "T-重1", Some(PID)));
    assert_eq!(sent[0].requested_by, "PC1");
    assert_eq!(env.asked.lock().unwrap()[0], p.hooked.lock().unwrap()[0], "認的是同一段對話");
    assert_eq!(results_ok(&p), vec!["T-重1 已開啟；晚按確認後開好了，第一句話已經補送"]);
    assert_eq!(saved(&p), None, "送出後不留");
    let (_l3, mut rx3, env3) = reopened(&p);
    *env3.late.lock().unwrap() = Some(false);
    tokio::time::sleep(WAIT).await;
    assert!(drain(&mut rx3).is_empty() && env3.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn _7378_剛開窗還在等就重開_也接著等() {
    let mut p = lharness(true).await;
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-重2", &cwd, first()));
    p.h.core.pull("bell", T0).await;
    wait_until(|| saved(&p).is_some()).await;
    p.rx.close();
    let (_l, mut rx, env) = reopened(&p);
    *env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(WAIT).await;
    assert_eq!(drain(&mut rx).len(), 1);
    assert!(results(&p.h).iter().all(|r| !r["detail"].as_str().unwrap().contains("已停止等待")), "重開前那份等待不能再回報，會把「已開啟」蓋掉：{:?}", results(&p.h));
}

#[tokio::test]
async fn _7378_重開後先在視窗裡說過話_不送() {
    let mut p = lharness(true).await;
    launch(&mut p, "T-重3", first()).await;
    p.rx.close();
    let (_l, mut rx, env) = reopened(&p);
    *env.late.lock().unwrap() = Some(true);
    tokio::time::sleep(WAIT).await;
    assert_eq!(drain(&mut rx)[0].first_message, None);
    assert_eq!(results_ok(&p), vec!["T-重3 已開啟；晚按確認後開好了；你已經在視窗裡說過話，第一句話就不再送"]);
    assert_eq!(saved(&p), None);
}

#[tokio::test]
async fn _7378_準時開好的_不留() {
    let mut p = lharness_with(true, true).await;
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-重4", &cwd, first()));
    p.h.core.pull("bell", T0).await;
    wait_until(|| !results_ok(&p).is_empty()).await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert_eq!(drain(&mut p.rx).len(), 1);
    assert_eq!(saved(&p), None);
}

#[tokio::test]
async fn _7378_超過一天_不等也不留() {
    let mut p = lharness(true).await;
    launch(&mut p, "T-重5", first()).await;
    p.rx.close();
    let mut v: Value = serde_json::from_str(&saved(&p).unwrap()).unwrap();
    let until = v[0]["until"].as_u64().unwrap();
    let day = 24 * 3_600_000;
    let now = crate::heartbeat::now_ms();
    assert!(until <= now + day && until > now + day - 60_000, "從第一次開始等算一天");
    v[0]["until"] = json!(now - 1);
    put(&p, &v.to_string());
    let (_l, mut rx, env) = reopened(&p);
    *env.late.lock().unwrap() = Some(false);
    assert_eq!(saved(&p), None, "那句話不能留在電腦上");
    tokio::time::sleep(WAIT).await;
    assert!(drain(&mut rx).is_empty() && env.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn _7378_等著等著滿一天_也收掉() {
    let mut p = lharness(true).await;
    launch(&mut p, "T-重6", first()).await;
    p.rx.close();
    let mut v: Value = serde_json::from_str(&saved(&p).unwrap()).unwrap();
    v[0]["until"] = json!(crate::heartbeat::now_ms() + 400);
    put(&p, &v.to_string());
    let (_l, mut rx, env) = reopened(&p);
    assert!(saved(&p).is_some());
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    assert_eq!(saved(&p), None);
    *env.late.lock().unwrap() = Some(false);
    tokio::time::sleep(WAIT).await;
    assert!(drain(&mut rx).is_empty());
}

#[tokio::test]
async fn _7378_沒有對話編號_檔案裡沒有它() {
    let mut p = lharness(false).await;
    launch(&mut p, "T-重7", first()).await;
    assert_eq!(saved(&p), None);
}

#[tokio::test]
async fn _7378_檔案壞掉_寫一行記錄_開新夥伴照常() {
    let mut p = lharness(true).await;
    put(&p, "{壞");
    let (_l, _rx, _env) = reopened(&p);
    assert_eq!(p.h.core.log.count("launch-late.json ignored: 內容壞了"), 1);
    assert_eq!(saved(&p), None, "壞掉的不留著，下次才存得進去");
    launch(&mut p, "T-重8", first()).await;
    assert!(saved(&p).unwrap().contains("T-重8"));
    assert_eq!(results(&p.h).last().unwrap()["status"], "unconfirmed");
}

#[cfg(unix)]
#[tokio::test]
async fn _7378_只有本人讀得到_那句話不寫進記錄() {
    use std::os::unix::fs::PermissionsExt;
    let mut p = lharness(true).await;
    launch(&mut p, "T-重9", first()).await;
    assert_eq!(std::fs::metadata(p.h.work.path().join(FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    p.rx.close();
    let _again = reopened(&p);
    assert_eq!(p.h.core.log.count("幫我看一下"), 0);
}

#[test]
fn _7378_守門_橋啟動時接著等() {
    let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/mod/start_run.rs"));
    let at = src.find("l.resume_late();").expect("橋啟動要讀回來");
    assert!(src[..at].contains("l.set_paired("), "取消要用的入口先接上");
}
