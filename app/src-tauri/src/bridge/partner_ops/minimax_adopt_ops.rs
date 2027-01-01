use super::adopt_close::{engine_at, Adopting};
use super::engines::acp_admin::Take;
use super::engines::minimax_adopt as ma;
use super::*;

impl PartnerOps {
    pub(super) fn execute_minimax_adopt(&self, op: &Op, pid: u32) -> OpResult {
        self.minimax_adopt(op, pid).unwrap_or_else(|why| why)
    }

    fn minimax_adopt(&self, op: &Op, pid: u32) -> Result<OpResult, OpResult> {
        let mine = self.adopting(pid, ma::ENGINE, ma::APP)?;
        let acp = self.acp_admin().ok_or_else(|| failed(crate::i18n::text("zh-Hant", "partner.adopt_no_bg", &[("app", mine.app)])))?;
        let talk = self.mcode_talk_of(&mine)?;
        let cfg = self.env.launch_config().map_err(|e| failed(crate::bridge::launcher::setup_error(self.env.headless_viewable().is_some(), &e)))?;
        if let Err(why) = crate::launch::config::allowed_cwd(&cfg, &talk.cwd) {
            let why = format!("{why}，{}", self.env.allow_folder_hint());
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_plan_failed", &[("app", mine.app), ("why", &why)])));
        }
        if let Some(holder) = acp.session_holder(&talk.session_id) {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_held", &[("app", mine.app), ("holder", &holder)])));
        }
        let name = self.mcode_partner_name(op, acp.as_ref(), &talk)?;
        let take = Take { profile: ma::PROFILE, name: &name, cwd: &talk.cwd, session_id: &talk.session_id };
        acp.can_take(&take).map_err(|e| failed(crate::i18n::text("zh-Hant", "partner.adopt_plan_failed", &[("app", mine.app), ("why", &e)])))?;
        let home = self.env.mcode_home();
        let kept = self.close_adopted(op, &mine, &|| ma::busy(&home, &talk.session_id).then(|| failed(crate::i18n::text("zh-Hant", "partner.adopt_busy_or_asking", &[("app", mine.app)]))))?;
        self.stage(op, "opening");
        let taken = acp.take(&take).map_err(|e| failed(crate::i18n::text("zh-Hant", "partner.adopt_not_opened", &[("app", mine.app), ("why", &e), ("manual", &ma::manual_command(&talk))])))?;
        let unsaved = if taken.remembered { String::new() } else { crate::i18n::text("zh-Hant", "partner.adopt_bg_unsaved", &[]) };
        Ok(ok(
            crate::i18n::text("zh-Hant", "partner.adopt_bg_done", &[("app", mine.app), ("who", &name)]) + &unsaved,
            Some(json!({ "kind": "bg_adopt", "app": mine.app, "name": name, "old_pid": pid, "kept_terminal": kept, "remembered": taken.remembered })),
        ))
    }

    fn mcode_talk_of(&self, mine: &Adopting) -> Result<ma::Talk, OpResult> {
        let os = self.env.os();
        let (Some(cwd), Some(started_ms)) = (os.cwd(mine.pid), os.started_ms(mine.pid)) else {
            return Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_no_folder", &[("app", mine.app)])));
        };
        let table = os.processes();
        let family = |pid: u32| pid == mine.pid || switch::ancestors(&table, mine.pid).contains(&pid) || switch::ancestors(&table, pid).contains(&mine.pid);
        let neighbors = table.iter().filter(|p| !family(p.pid) && engine_at(os, p) == Some(mine.engine) && os.cwd(p.pid).is_some_and(|c| ma::same_folder(&c, &cwd))).count();
        let talks = if neighbors > 0 { vec![] } else { self.env.mcode_talks(&cwd).map_err(|e| failed(crate::i18n::text("zh-Hant", "partner.adopt_list_failed", &[("app", mine.app), ("why", &e)])))? };
        ma::resolve(&ma::Facts { cwd: &cwd, started_ms, neighbors }, &talks).map_err(|why| failed(why.told()))
    }

    fn mcode_partner_name(&self, op: &Op, acp: &dyn AcpAdmin, talk: &ma::Talk) -> Result<String, OpResult> {
        let asked = op.new_name.trim();
        let wanted = if asked.is_empty() { ma::partner_name(&talk.cwd, &talk.session_id).to_vec() } else { vec![asked.to_string()] };
        if !wanted.iter().all(|n| is_compliant(n)) {
            return Err(failed(NEW_NAME_HINT));
        }
        for shown in &wanted {
            let on_books = acp.name_recorded(shown).map_err(|e| failed(crate::i18n::text("zh-Hant", "partner.adopt_plan_failed", &[("app", ma::APP), ("why", &e)])))?;
            if !on_books && !self.typed_name_in_use(shown, NameScope::Windows { awaiting: true }) {
                return Ok(shown.clone());
            }
        }
        Err(failed(crate::i18n::text("zh-Hant", "partner.adopt_taken", &[("who", &wanted[0])])))
    }
}
