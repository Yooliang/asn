use super::invite_link;
use std::path::Path;

const FILE: &str = "open-request.txt";

pub(crate) fn by_person(args: &[String]) -> bool {
    !args.iter().any(|a| a.starts_with("--"))
}

pub(crate) fn hand_over(dir: &Path, args: &[String], running: u32) {
    if let Some(link) = invite_link::invite_link_from_args(args) {
        if let Err(e) = invite_link::drop_in_inbox(dir, link.payload()) {
            elog!("[ASN] 邀請沒有交給正在跑的 ASN：{e}");
        }
    }
    if by_person(args) {
        let_it_come_forward(running);
        if let Err(e) = crate::settings::atomic::write(&dir.join(FILE), b"open", crate::settings::atomic::STATE) {
            elog!("[ASN] 沒辦法請正在跑的 ASN 把視窗叫出來：{e}");
        }
    }
}

pub(crate) fn take(dir: &Path) -> bool {
    !dir.as_os_str().is_empty() && std::fs::remove_file(dir.join(FILE)).is_ok()
}

#[cfg(windows)]
fn let_it_come_forward(pid: u32) {
    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid) };
}

#[cfg(not(windows))]
fn let_it_come_forward(_pid: u32) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn opening_again_asks_once_and_automatic_starts_do_not() {
        let d = tempfile::tempdir().unwrap();
        hand_over(d.path(), &args(&[]), 1);
        assert!(take(d.path()) && !take(d.path()), "叫一次，只叫一次");
        for auto in [&["--background"][..], &["--after-pid", "11"], &["--background", "asn://invite/AbCdEf0123456789_-xyz"]] {
            hand_over(d.path(), &args(auto), 1);
            assert!(!take(d.path()), "{auto:?}");
        }
        assert!(!take(Path::new("")));
    }

    #[test]
    fn invite_link_is_still_handed_over_and_brings_the_window() {
        let d = tempfile::tempdir().unwrap();
        hand_over(d.path(), &args(&["asn://invite/AbCdEf0123456789_-xyz"]), 1);
        assert_eq!(invite_link::take_from_inbox(d.path()), Some(invite_link::InviteLink::Code("AbCdEf0123456789_-xyz".into())));
        assert!(take(d.path()));
    }
}
