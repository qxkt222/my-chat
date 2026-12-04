// db/conversations.rs — Conversations & messages (sled key-value)

#![allow(unused_imports)]

use super::{key, log_corrupt_record, tree, try_scan_prefix};
use serde::{Deserialize, Serialize};

mod conv;
mod msg;
#[cfg(test)]
mod tests;
mod types;

pub use conv::{
    create_conv, delete_conv, list_convs, rename_conv, update_conv, update_conv_summary,
};
pub use msg::{
    add_msg, add_msgs_batch, clear_messages, delete_last_asm_msg, list_msgs, set_msg_bookmark,
    update_msg_content, update_msg_error, update_msg_reasoning,
};
pub(crate) use types::validate_id;
pub use types::{default_work_mode, Conversation, Message};
