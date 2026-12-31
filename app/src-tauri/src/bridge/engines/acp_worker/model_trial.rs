use super::*;

pub(super) struct ModelTrial {
    file: std::path::PathBuf,
    model: String,
    before: Option<String>,
}

const REFUSED_WORDS: [&str; 8] = ["not found", "unknown", "invalid", "unsupported", "not supported", "does not exist", "unrecognized", "no such"];

const NOTICE_WORDS: [&str; 5] = ["warning", "warn", "notice", "info", "hint"];

fn only_notices(text: &str) -> bool {
    text.split(" | ").all(|line| {
        let said = line.rsplit('：').next().unwrap_or(line).trim_start_matches(|c: char| !c.is_alphanumeric());
        let word: String = said.chars().take_while(|c| c.is_alphanumeric()).collect();
        NOTICE_WORDS.contains(&word.as_str())
    })
}

pub(super) fn model_refused(err: &WorkerError, session_id: &str) -> bool {
    if !matches!(err.code, "crash" | "agent") || is_network_error(&err.message) || upstream_5xx(&err.message).is_some() {
        return false;
    }
    let text = err.message.to_lowercase();
    (err.code == "crash" && session_id.is_empty() && !only_notices(&text)) || (text.contains("model") && REFUSED_WORDS.iter().any(|w| text.contains(w)))
}

impl Worker {
    pub(super) fn begin_model_trial(&self, file: std::path::PathBuf, model: String, before: Option<String>) {
        if self.i.cfg.protocol == "agy-stream" {
            self.st.lock().unwrap().model_trial = Some(ModelTrial { file, model, before });
        }
    }

    pub(super) fn driver_gone(&self, tail: &str, session_id: &str) {
        self.log(format!("驅動行程結束了{}", if tail.is_empty() { String::new() } else { format!("：{tail}") }));
        if !tail.is_empty() {
            self.judge_model_trial(&WorkerError::classify(tail, "crash", tail), session_id);
        }
    }

    pub(super) fn end_model_trial(&self) {
        self.st.lock().unwrap().model_trial = None;
    }

    pub(super) fn judge_model_trial(&self, err: &WorkerError, session_id: &str) {
        if !model_refused(err, session_id) {
            return;
        }
        let Some(t) = self.st.lock().unwrap().model_trial.take() else { return };
        let Some(key) = self.i.cfg.key() else { return };
        match crate::bridge::engines::acp_models::take_back(&t.file, &key, &t.model, t.before.as_deref()) {
            Ok(true) => self.log(format!("model {} never answered; saved model taken back", t.model)),
            Ok(false) => {}
            Err(e) => self.log(format!("model {} never answered; could not take back the saved model: {e}", t.model)),
        }
    }
}
