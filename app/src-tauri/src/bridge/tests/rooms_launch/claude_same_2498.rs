use super::*;

#[tokio::test]
async fn _2498_遠端開視窗_活視窗現名只差空格與連字號_回報原因_不開第二個() {
    let mut l = lharness(|s, p| FakeEnv::with(s, p, |e| { e.live = vec!["my partner".into()]; }), (30_000, 60_000, 20)).await;
    let cwd = l.proj.path().to_path_buf();
    l.h.fr.st.lock().unwrap().launches.push(lreq(1, "my-partner", &cwd, json!({})));
    l.h.core.pull("bell", T0).await;
    wait_until(|| results(&l.h).len() == 1).await;
    let r = results(&l.h)[0].clone();
    assert_eq!(r["status"], "failed");
    let d = r["detail"].as_str().unwrap();
    assert!(d.contains("「my partner」") && d.contains("當成同一個名字") && d.ends_with("請換一個名字"), "{d}");
    assert!(l.env.started.lock().unwrap().is_empty(), "不開第二個");
}

#[test]
fn 守門_遠端開窗先即時查同名活視窗_用本機開窗同一套查法_在記開窗次數之前() {
    let src = &crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/launcher.rs"));
    assert!(src.contains("crate::launch::console::live_partner_pid(engine, name).is_some()"), "要用 #653 本機開窗同一套 live_partner_pid（含程序編號重用核對）");
    let begin = src.find("async fn begin(").unwrap();
    let check = src[begin..].find("env1.live_window(").expect("遠端開窗前要查同名活視窗");
    let hist = src[begin..].find("self.write_history(").unwrap();
    assert!(check < hist, "要在記每小時開窗次數之前查，擋下的不算");
}
