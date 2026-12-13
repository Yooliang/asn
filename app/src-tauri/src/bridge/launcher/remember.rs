use std::path::Path;

pub(crate) fn remember_opened(data_dir: &Path, cwd: &str, opened: Result<u32, String>, log: &dyn Fn(&str)) -> Result<u32, String> {
    let pid = opened?;
    if let Err(e) = crate::launch::cwds::add_to_prefs_allow(data_dir, cwd) {
        log(&format!("[launch] 視窗開好了，但這個工作資料夾沒有記下來，重開機後這位夥伴可能接不回來：{cwd}：{e}"));
    }
    Ok(pid)
}

#[cfg(test)]
mod tests_3681;
