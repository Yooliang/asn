use super::DEVICE_FALLBACK;

pub fn computer_name(env: impl Fn(&str) -> Option<String>) -> String {
    let raw = env("COMPUTERNAME").or_else(|| env("HOSTNAME")).unwrap_or_default();
    let clean: String = raw.chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(40).collect();
    if clean.is_empty() { DEVICE_FALLBACK.to_string() } else { clean }
}

pub fn this_computer_name() -> String {
    computer_name(|k| {
        let set = std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        if k == "HOSTNAME" { set.or_else(os_hostname) } else { set }
    })
}

#[cfg(target_os = "linux")]
fn os_hostname() -> Option<String> {
    match std::fs::read_to_string("/proc/sys/kernel/hostname") {
        Ok(s) => short_hostname(&s),
        Err(e) => {
            elog!("讀不到電腦名稱，用預設的：{e}");
            None
        }
    }
}

#[cfg(not(target_os = "linux"))]
fn os_hostname() -> Option<String> {
    None
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn short_hostname(raw: &str) -> Option<String> {
    let first = raw.trim().split('.').next().unwrap_or("").trim();
    let usable = !first.is_empty() && !first.eq_ignore_ascii_case("localhost") && first != "(none)";
    usable.then(|| first.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 主機名稱_取第一段_沒有取過名字的不算() {
        assert_eq!(short_hostname("mylaptop\n").as_deref(), Some("mylaptop"));
        assert_eq!(short_hostname("mylaptop.lan\n").as_deref(), Some("mylaptop"));
        for none in ["", "\n", "localhost", "localhost.localdomain", "LOCALHOST", "(none)"] {
            assert_eq!(short_hostname(none), None, "{none}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_沒有環境變數也讀得到電腦名稱() {
        let real = std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap();
        assert_eq!(os_hostname(), short_hostname(&real));
    }
}
