use super::{ModelSource, Reads};
use crate::agent_tools::models::{Code, Vendor, VendorModels};

pub const SOURCE: ModelSource = ModelSource { vendor: Vendor::Claude, id: "claude", program: "claude", reads: Reads::Never, from_text: |_| unsupported(), report_max: None, slow_to_ask: false };

fn unsupported() -> VendorModels {
    VendorModels::unavailable(Vendor::Claude, Code::Unsupported, "claude has no command that lists models (claude --help only has --model)")
}
