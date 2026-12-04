// src/commands/db.rs :: skills (split by responsibility; logic unchanged)
#![allow(unused_imports)]

use crate::db;
use serde::{Deserialize, Serialize};

use super::dto::SkillDto;

#[tauri::command]
pub fn create_skill(skill: SkillDto) -> Result<(), String> {
    db::skills::create_skill(&db::skills::Skill {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        system_prompt: skill.system_prompt,
        model: skill.model,
        temperature: skill.temperature,
        category: skill.category,
        tags_json: skill.tags_json,
        created_at: skill.created_at,
        updated_at: skill.updated_at,
        tools_json: skill.tools_json,
        memory_tags: skill.memory_tags,
        lite_enabled: skill.lite_enabled,
    })
}

#[tauri::command]
pub fn list_skills() -> Result<Vec<SkillDto>, String> {
    db::skills::list_skills().map(|list| {
        list.into_iter()
            .map(|s| SkillDto {
                id: s.id,
                name: s.name,
                description: s.description,
                system_prompt: s.system_prompt,
                model: s.model,
                temperature: s.temperature,
                category: s.category,
                tags_json: s.tags_json,
                created_at: s.created_at,
                updated_at: s.updated_at,
                tools_json: s.tools_json,
                memory_tags: s.memory_tags,
                lite_enabled: s.lite_enabled,
            })
            .collect()
    })
}

#[tauri::command]
pub fn update_skill(skill: SkillDto) -> Result<(), String> {
    db::skills::update_skill(&db::skills::Skill {
        id: skill.id,
        name: skill.name,
        description: skill.description,
        system_prompt: skill.system_prompt,
        model: skill.model,
        temperature: skill.temperature,
        category: skill.category,
        tags_json: skill.tags_json,
        created_at: skill.created_at,
        updated_at: skill.updated_at,
        tools_json: skill.tools_json,
        memory_tags: skill.memory_tags,
        lite_enabled: skill.lite_enabled,
    })
}

#[tauri::command]
pub fn delete_skill_cmd(id: String) -> Result<(), String> {
    db::skills::delete_skill(&id)
}
