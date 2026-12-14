//! 往資料夾裡的一個記錄檔加一行：行首是毫秒時間，檔案超過 64 KB 就只留後半，寫不進去就算了（記錄不能影響主流程）。
//! 安裝記錄（agent_setup 的 install.log）與終端服務記錄（launch/mux 的 mux.log）共用。
use std::path::Path;

/// 檔案超過這麼多位元組就截掉前半
const MAX: usize = 64 * 1024;

/// 在 `dir` 底下的 `file` 末尾加一行 `<毫秒時間> <line>`；資料夾不存在就先建
pub(crate) fn append_line(dir: &Path, file: &str, line: &str) {
    let _ = std::fs::create_dir_all(dir);
    let p = dir.join(file);
    let mut old = std::fs::read_to_string(&p).unwrap_or_default();
    if old.len() > MAX {
        let mut cut = old.len() - MAX / 2;
        while !old.is_char_boundary(cut) {
            cut += 1;
        }
        old = old[cut..].to_string();
    }
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let _ = std::fs::write(&p, format!("{old}{at} {line}\n"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 每次加一行_沒有資料夾會先建() {
        let d = tempfile::tempdir().unwrap();
        let sub = d.path().join("a").join("b");
        append_line(&sub, "x.log", "第一行");
        append_line(&sub, "x.log", "第二行");
        let text = std::fs::read_to_string(sub.join("x.log")).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].ends_with(" 第一行") && lines[1].ends_with(" 第二行"));
        assert!(lines[0].split(' ').next().unwrap().parse::<u128>().is_ok(), "行首是毫秒時間：{}", lines[0]);
    }

    #[test]
    fn 超過上限只留後半_而且不切在字的中間() {
        let d = tempfile::tempdir().unwrap();
        let big = "字".repeat(MAX / 3 + 10);
        std::fs::write(d.path().join("x.log"), &big).unwrap();
        assert!(big.len() > MAX);
        append_line(d.path(), "x.log", "新的一行");
        let text = std::fs::read_to_string(d.path().join("x.log")).unwrap();
        assert!(text.len() < MAX, "只留後半：{}", text.len());
        assert!(text.trim_end().ends_with(" 新的一行"));
    }
}
