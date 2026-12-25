#[cfg(target_os = "linux")]
pub(super) fn read() -> Option<String> {
    match std::fs::read_to_string("/proc/sys/kernel/hostname") {
        Ok(s) => first_label(&s),
        Err(e) => {
            elog!("讀不到電腦名稱，用預設的：{e}");
            None
        }
    }
}

#[cfg(not(target_os = "linux"))]
pub(super) fn read() -> Option<String> {
    None
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn first_label(raw: &str) -> Option<String> {
    let first = raw.trim().split('.').next().unwrap_or("").trim();
    let usable = !first.is_empty() && !first.eq_ignore_ascii_case("localhost") && first != "(none)";
    usable.then(|| first.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 主機名稱_取第一段_沒有取過名字的不算() {
        assert_eq!(first_label("mylaptop\n").as_deref(), Some("mylaptop"));
        assert_eq!(first_label("mylaptop.lan\n").as_deref(), Some("mylaptop"));
        for none in ["", "\n", "localhost", "localhost.localdomain", "LOCALHOST", "(none)"] {
            assert_eq!(first_label(none), None, "{none}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_沒有環境變數也讀得到電腦名稱() {
        let real = std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap();
        assert_eq!(read(), first_label(&real));
    }
}
