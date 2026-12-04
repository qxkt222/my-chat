// db/settings.rs — Models & settings

#![allow(unused_imports)]

use super::{encryption, key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

mod keys;
mod model;
mod sanitize;
#[cfg(test)]
mod tests;

pub use keys::{get_setting, save_setting};
pub(crate) use keys::{get_setting_in, save_setting_in};
pub use model::{
    delete_all_models, delete_model, get_model_decrypted, list_models, list_models_decrypted,
    save_model, ModelConfig,
};
pub(crate) use model::{is_false, list_models_decrypted_in, list_models_in, save_model_in};
pub use sanitize::{is_sensitive_key, sanitize_models};
pub(crate) use sanitize::{
    looks_like_host, migrate_plaintext_sensitive, normalize_api_url, sanitize_models_in,
    strip_url_tail, url_authority, ModelUrlCheck, SanitizeReport,
};
