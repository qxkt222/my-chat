// commands/db.rs — Database Tauri commands (sled backend)

#![allow(unused_imports)]

use crate::db;
use serde::{Deserialize, Serialize};

mod conversations;
mod dto;
mod models;
mod skills;
#[cfg(test)]
mod tests;

pub(crate) use conversations::batch_delete_with;
pub use conversations::{
    __cmd__add_msg, __cmd__batch_add_messages, __cmd__batch_delete_convs, __cmd__clear_messages,
    __cmd__create_conv, __cmd__delete_conv, __cmd__delete_last_asm_msg, __cmd__list_convs,
    __cmd__list_msgs, __cmd__load_all, __cmd__rename_conv, __cmd__set_msg_bookmark,
    __cmd__update_conv_summary, __cmd__update_msg_content, __cmd__update_msg_error,
    __cmd__update_msg_reasoning, __tauri_command_name_add_msg,
    __tauri_command_name_batch_add_messages, __tauri_command_name_batch_delete_convs,
    __tauri_command_name_clear_messages, __tauri_command_name_create_conv,
    __tauri_command_name_delete_conv, __tauri_command_name_delete_last_asm_msg,
    __tauri_command_name_list_convs, __tauri_command_name_list_msgs, __tauri_command_name_load_all,
    __tauri_command_name_rename_conv, __tauri_command_name_set_msg_bookmark,
    __tauri_command_name_update_conv_summary, __tauri_command_name_update_msg_content,
    __tauri_command_name_update_msg_error, __tauri_command_name_update_msg_reasoning, add_msg,
    batch_add_messages, batch_delete_convs, clear_messages, create_conv, delete_conv,
    delete_last_asm_msg, list_convs, list_msgs, load_all, rename_conv, set_msg_bookmark,
    update_conv_summary, update_msg_content, update_msg_error, update_msg_reasoning,
};
pub use dto::{
    BatchDeleteFailure, BatchDeleteResult, ConvDto, LoadAllResult, ModelDto, MsgDto, SkillDto,
};
pub(crate) use models::is_false;
pub use models::{
    __cmd__delete_all_models, __cmd__delete_model, __cmd__get_setting, __cmd__get_settings_batch,
    __cmd__list_models, __cmd__list_models_decrypted, __cmd__save_model, __cmd__save_setting,
    __tauri_command_name_delete_all_models, __tauri_command_name_delete_model,
    __tauri_command_name_get_setting, __tauri_command_name_get_settings_batch,
    __tauri_command_name_list_models, __tauri_command_name_list_models_decrypted,
    __tauri_command_name_save_model, __tauri_command_name_save_setting, delete_all_models,
    delete_model, get_setting, get_settings_batch, list_models, list_models_decrypted, save_model,
    save_setting,
};
pub use skills::{
    __cmd__create_skill, __cmd__delete_skill_cmd, __cmd__list_skills, __cmd__update_skill,
    __tauri_command_name_create_skill, __tauri_command_name_delete_skill_cmd,
    __tauri_command_name_list_skills, __tauri_command_name_update_skill, create_skill,
    delete_skill_cmd, list_skills, update_skill,
};
