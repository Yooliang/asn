use super::*;

pub(crate) fn status_with_fallback(base: &Path, fallback_usable: bool) -> FetchStatus {
    quiet_if_fallback(status(base), fallback_usable)
}

pub(super) fn quiet_if_fallback(st: FetchStatus, fallback_usable: bool) -> FetchStatus {
    if st.state == "failed" && fallback_usable {
        return FetchStatus { state: "", kind: "", detail: String::new() };
    }
    st
}
