use super::fake_claude::GOOD_CODE;
use super::rig::*;
use super::test_world::{build_with, key, now_s, P_NODE};
use super::{binary, run, verify};
use crate::agent_setup::proc::{PartnerSpawner, Spawner, EXE_SWAPPED};
use crate::device_id;
use std::os::unix::fs::PermissionsExt;
use std::time::Duration;

struct KillGroup(i32);

impl Drop for KillGroup {
    fn drop(&mut self) {
        unsafe { libc::killpg(self.0, libc::SIGKILL) };
    }
}

fn files_under(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            files_under(&p, out);
        } else {
            out.push(p);
        }
    }
}

fn alive(marker: &str) -> bool {
    std::fs::read_dir("/proc").unwrap().flatten().any(|e| std::fs::read(e.path().join("cmdline")).map(|c| String::from_utf8_lossy(&c).contains(marker)).unwrap_or(false))
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權碼不出現在任何記錄_檔案_後台請求_程序參數_環境() {
    let rig = Rig::new();
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.fake.read("got_code"), GOOD_CODE, "子程序有收到");
    assert!(rig.last_result().0);
    assert!(!rig.log().contains(GOOD_CODE));
    assert!(!rig.relay_srv.raw_all().contains(GOOD_CODE), "後台只看得到密文");
    for name in ["login_env", "login_cmdline", "after_cmdline", "after_environ", "all_cmdlines", "status_env.log", "spawns.log"] {
        assert!(!rig.fake.read(name).contains("GOOD#CODE"), "{name}");
    }
    assert!(rig.fake.read("after_cmdline").contains("auth login --claudeai"));
    let mut all = vec![];
    files_under(&rig.work, &mut all);
    for f in all {
        let bytes = std::fs::read(&f).unwrap();
        assert!(!bytes.windows(GOOD_CODE.len()).any(|w| w == GOOD_CODE.as_bytes()), "{}", f.display());
    }
    assert!(!rig.last_result().1.contains("GOOD"));
}

#[tokio::test(flavor = "multi_thread")]
async fn 子程序用夥伴的環境_家目錄與設定資料夾_不帶節點金鑰() {
    let rig = Rig::new();
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    let env = rig.fake.read("login_env");
    let keys: Vec<&str> = env.lines().filter_map(|l| l.split('=').next()).filter(|k| !["PWD", "SHLVL", "_", "OLDPWD"].contains(k)).collect();
    let mut sorted = keys.clone();
    sorted.sort();
    assert_eq!(sorted, vec!["CLAUDE_CODE_FULL_SIGN_IN_LINK", "HOME", "PATH"], "{env}");
    assert!(env.contains(&format!("HOME={}", rig.fake.home.display())));
    assert_eq!(rig.fake.read("status_env.log").lines().next().unwrap(), format!("{}|", rig.fake.home.display()), "查登入用同一份環境");
}

#[test]
fn 正式的環境_用夥伴視窗那份_加上完整網址變數() {
    let env = super::agent::Config::live().env;
    assert!(env.iter().any(|(k, v)| k == "CLAUDE_CODE_FULL_SIGN_IN_LINK" && v == "1"));
    assert!(env.iter().all(|(k, _)| !crate::launch::config::env_filtered_out(k) || k == "CLAUDE_CODE_FULL_SIGN_IN_LINK"));
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權到了別的家目錄_不算成功() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.fake.set("mode", "wronghome");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::WRONG_HOME_TEXT.to_string()));
    assert!(rig.log().contains("partner home shows no account"));
}

#[tokio::test(flavor = "multi_thread")]
async fn _7943_那台沒網路_手機說的是網路_不叫人重貼授權碼() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.fake.set("mode", "offline");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, super::words::NO_NETWORK_TEXT.to_string()));
}

#[tokio::test(flavor = "multi_thread")]
async fn 結束後輪詢登入狀態_第三次才好也算成功_五次都沒好就失敗() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.fake.set("status_after", "3");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert!(rig.last_result().0);
    assert_eq!(rig.fake.read("status_n").trim(), "3");
    let rig = Rig::new();
    rig.pair_phone();
    rig.fake.set("status_after", "9");
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    let (ok, text) = rig.last_result();
    assert!(!ok && text == super::words::NOT_CONFIRMED_TEXT, "{text}");
    assert_eq!(rig.fake.read("status_n").trim(), "5", "最多五次");
}

#[tokio::test(flavor = "multi_thread")]
async fn 手機取消_子程序收掉_授權碼沒有交出去() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.relay_srv.script.deny.store(true, std::sync::atomic::Ordering::SeqCst);
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::DECLINED_TEXT.to_string()));
    assert_eq!(rig.fake.read("got_code"), "");
    assert!(!rig.work.join(super::agent::PID_FILE).exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權碼送回來時剛好斷線_說本人送出了但那台沒收到() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.relay_srv.script.delivered.store(true, std::sync::atomic::Ordering::SeqCst);
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::SENT_LOST_TEXT.to_string()));
    assert_eq!(rig.fake.read("got_code"), "");
}

#[tokio::test(flavor = "multi_thread")]
async fn 後台說那台沒綁定帳號_不白等_固定一句_子程序收掉() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.relay_srv.script.not_owned.store(true, std::sync::atomic::Ordering::SeqCst);
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::NOT_BOUND_TEXT.to_string()));
    assert_eq!(rig.fake.read("got_code"), "");
    rig.relay.set_caps_source(crate::cloud_node::FILE, std::sync::Arc::new(|| None));
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, format!("{} --cloud", run::NOT_BOUND_TEXT)));
}

#[tokio::test(flavor = "multi_thread")]
async fn 網址放回時後台說這筆已不在_固定一句_不再要授權碼() {
    let rig = Rig::new();
    rig.pair_phone();
    rig.relay_srv.script.put_gone.store(true, std::sync::atomic::Ordering::SeqCst);
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, run::GONE_TEXT.to_string()));
    assert_eq!(rig.relay_srv.count("secret_request"), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn 開起來的不是檢查過的_整組殺掉_白話錯誤_沒有送網址() {
    let rig = Rig::with(|c| c.expect_exe = Some("/nonexistent/other".into()));
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, super::words::EXE_SWAPPED_TEXT.to_string()));
    assert!(rig.log().contains(EXE_SWAPPED), "原文進記錄");
    assert_eq!(rig.relay_srv.count("asn_setup_code_put") + rig.relay_srv.count("secret_request"), 0);
    assert!(!rig.work.join(super::agent::PID_FILE).exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn 檔案別人可寫_不開程序_白話回到手機() {
    let rig = Rig::new();
    rig.pair_phone();
    std::fs::set_permissions(&rig.fake.exe, std::fs::Permissions::from_mode(0o777)).unwrap();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, binary::WRITABLE.to_string()));
    assert_eq!(rig.fake.spawns(), 0);
    assert!(rig.log().contains("claude binary refused"));
}

#[tokio::test(flavor = "multi_thread")]
async fn 擁有者不是服務帳號_不開程序() {
    let rig = Rig::with(|c| {
        c.euid = 1;
        c.owner_of = |_| 4242;
    });
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, binary::NOT_SERVICE.to_string()));
    assert_eq!(rig.fake.spawns(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn 找不到_claude_回沒安裝() {
    let rig = Rig::with(|c| c.resolve = Box::new(|| None));
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, binary::MISSING.to_string()));
}

#[tokio::test(flavor = "multi_thread")]
async fn 手機換了金鑰_沒證明講舊金鑰_有證明才取代並通知換鑰() {
    let rig = Rig::new();
    rig.pair_phone();
    let code = rig.issue_code();
    let (_d, new_key) = key_of();
    let b = build_with(&new_key, &rig.node_pub(), &new_key.public_b64(), now_s(), None);
    rig.agent.handle(ask_of(&b, &new_key.public_b64())).await;
    assert_eq!(rig.last_result(), (false, verify::OLD_KEY.to_string()));
    assert_eq!(rig.fake.spawns(), 0);
    let b = build_with(&new_key, &rig.node_pub(), &new_key.public_b64(), now_s(), Some(&code));
    rig.agent.handle(ask_of(&b, &new_key.public_b64())).await;
    assert!(rig.last_result().0);
    assert_eq!(device_id::live::known(&rig.work).unwrap().peer(P_NODE).unwrap().sign_pub, new_key.public_b64());
    let kinds = |rig: &Rig| rig.relay_srv.bodies("device_key_alert").iter().map(|b| b["kind"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    assert_eq!(kinds(&rig), vec!["repaired"], "配對成功：不寄「已拒絕連線」那一種");
    rig.relay_srv.script.old_alert.store(true, std::sync::atomic::Ordering::SeqCst);
    device_id::live::alert(&rig.relay, P_NODE, "repaired", &new_key.public_b64()).await;
    assert_eq!(kinds(&rig), vec!["repaired", "repaired", "first"], "還沒更新的後台不認得新種類，退回第一次連到那一種");
}

fn key_of() -> (tempfile::TempDir, device_id::DeviceKey) {
    key()
}

#[tokio::test(flavor = "multi_thread")]
async fn 橋重啟時_上次留下的授權程序整組收掉_記錄一行() {
    let rig = Rig::new();
    let sleep = std::fs::canonicalize("/bin/sleep").unwrap();
    let sp = PartnerSpawner { pid_file: rig.work.join(super::agent::PID_FILE), env: vec![("PATH".into(), "/usr/bin:/bin".into())], expect_exe: sleep.clone() };
    let proc = sp.spawn(&sleep, &["31341.5"]).ok().unwrap();
    let _cleanup = KillGroup(proc.pid() as i32);
    std::mem::forget(proc);
    assert!(alive("31341.5"));
    rig.agent.reap_stale();
    std::thread::sleep(Duration::from_millis(300));
    assert!(!alive("31341.5"));
    assert!(!rig.work.join(super::agent::PID_FILE).exists());
    assert!(rig.log().contains("reaped a leftover"));
}

#[tokio::test(flavor = "multi_thread")]
async fn 授權碼被拒_走完整條路徑_手機只拿到固定句子_原文進記錄() {
    let rig = Rig::new();
    rig.pair_phone();
    *rig.relay_srv.script.answer.lock().unwrap() = Some("WRONG-CODE-EPERM-POISON-123".to_string());
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    let (ok, detail) = rig.last_result();
    assert!(!ok);
    assert_eq!(detail, super::words::CODE_REJECTED_TEXT);
    assert!(!detail.contains("登入") && !detail.contains("結束碼"), "{detail}");
    assert!(!rig.log().contains("WRONG-CODE-EPERM-POISON-123"), "授權碼不進記錄");
}

#[tokio::test(flavor = "multi_thread")]
async fn 腳本式安裝_不開程序_固定句子回手機() {
    let rig = Rig::with(|c| c.refuse_script = true);
    rig.pair_phone();
    let (_, ask) = rig.request(None);
    rig.agent.handle(ask).await;
    assert_eq!(rig.last_result(), (false, binary::SCRIPT_INSTALL.to_string()));
    assert_eq!(rig.fake.spawns(), 0);
    assert!(rig.log().contains("script-style"));
    assert!(!rig.log().contains("claude binary refused: /proc"));
}
