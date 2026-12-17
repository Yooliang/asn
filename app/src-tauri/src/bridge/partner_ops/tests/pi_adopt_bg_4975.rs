use super::*;

const LINUX_PI: &str = "/usr/bin/node /home/a/.npm-global/lib/node_modules/@mariozechner/pi-coding-agent/dist/cli.js";

#[test]
fn _4975_背景跑的_pi_不能接手_什麼都不關也不開() {
    for extra in ["--mode rpc", "--mode json", "--mode=rpc", "--mode=json", "--mode=print", "-p 整理這個資料夾"] {
        let r = rig(Opt::default());
        let pid = put_user_pi(&r, &[(SID_A, NOW)]);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        r.os().cmd.lock().unwrap().insert(pid, format!("{LINUX_PI} {extra}"));
        let res = r.run("handover", json!({ "name": format!("pi #{pid}") }));
        assert_eq!(res.status, "failed", "{extra}");
        assert!(res.detail.contains("背景跑的") && res.detail.contains("沒有動"), "{extra}：{}", res.detail);
        assert!(r.terminated().is_empty() && r.env.pi_launched.lock().unwrap().is_empty(), "{extra}：不關也不開");
    }
}

#[test]
fn _4975_linux_名單沒帶前景背景的_pi_照樣接手() {
    let r = rig(Opt::default());
    let pid = put_user_pi(&r, &[(SID_A, NOW)]);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    r.os().cmd.lock().unwrap().insert(pid, format!("{LINUX_PI} --model claude-sonnet-4-5"));
    let res = r.run("handover", json!({ "name": format!("pi #{pid}"), "new_name": "Pi妹妹" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.terminated(), vec![4002, 4001]);
    assert!(r.env.pi_launched.lock().unwrap()[0].2.ends_with(&format!("{SID_A}.jsonl")));
}

#[test]
fn _4975_linux_程序名被改成_pi_讀不到參數時_看標準輸入不在終端機就擋() {
    for (tty, ok) in [(Some(false), false), (Some(true), true), (None, true)] {
        let r = rig(Opt::default());
        let pid = put_user_pi(&r, &[(SID_A, NOW)]);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        r.os().table.lock().unwrap().iter_mut().filter(|p| p.pid == pid).for_each(|p| p.name = "pi".into());
        r.os().cmd.lock().unwrap().insert(pid, crate::launch::local::win_cmdline(&["pi".to_string(), String::new(), String::new()]));
        if let Some(t) = tty {
            r.os().on_tty.lock().unwrap().insert(pid, t);
        }
        let res = r.run("handover", json!({ "name": format!("pi #{pid}") }));
        assert_eq!(res.status == "ok", ok, "{tty:?}：{}", res.detail);
        assert_eq!(r.terminated().is_empty(), !ok, "{tty:?}");
    }
}
