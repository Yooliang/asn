use super::super::acp_sensitive::{multi_linked, opened_path, SensitiveRoots};
use super::{forms_of, norm, real_path, valid_conv_id};
use std::path::Path;

pub fn agy_internal_write(paths: &[String], brain: &Path, base: &Path, roots: Option<&SensitiveRoots>) -> bool {
    let Ok(real_brain) = std::fs::canonicalize(brain) else { return false };
    let prefix = format!("{}/", norm(&real_brain).trim_end_matches('/'));
    paths.iter().flat_map(|p| forms_of(p, roots, &[])).any(|form| {
        real_path(base, &form).is_some_and(|r| {
            norm(&r).strip_prefix(&prefix).and_then(|rest| rest.split('/').nth(1)).is_some_and(|sys| sys.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".system_generated"))
        })
    })
}

fn parts_under_brain(p: &str, brain: &Path, base: &Path) -> Option<Vec<String>> {
    let real_brain = std::fs::canonicalize(brain).ok()?;
    let prefix = format!("{}/", norm(&real_brain).trim_end_matches('/'));
    let opened = opened_path(base, p)?;
    let n = norm(&opened);
    if n != norm(&real_path(base, p)?) || multi_linked(&opened) {
        return None;
    }
    Some(n.strip_prefix(&prefix)?.split('/').map(str::to_string).collect())
}

pub fn agy_own_step_output(paths: &[String], brain: &Path, conv: &str, base: &Path) -> bool {
    let want = norm(Path::new(conv));
    valid_conv_id(conv)
        && !paths.is_empty()
        && paths.iter().all(|p| {
            parts_under_brain(p, brain, base).is_some_and(|parts| match parts.as_slice() {
                [id, sys, steps, step, file] => *id == want && sys == ".system_generated" && steps == "steps" && !step.is_empty() && step.chars().all(|c| c.is_ascii_digit()) && file == "output.txt",
                _ => false,
            })
        })
}

pub fn agy_internal_read(paths: &[String], brain: &Path, base: &Path) -> bool {
    !paths.is_empty()
        && paths.iter().all(|p| {
            parts_under_brain(p, brain, base).is_some_and(|parts| match parts.as_slice() {
                [id, sys, ..] => valid_conv_id(id) && sys.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".system_generated"),
                _ => false,
            })
        })
}
