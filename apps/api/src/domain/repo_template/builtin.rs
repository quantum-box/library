//! Official templates that ship with the API, so the gallery is never
//! empty. One file for each language, with the same structure.
use chrono::{DateTime, Utc};
use once_cell::sync::Lazy;
use serde::Deserialize;

use super::{TemplateCategory, TemplateManifest};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TemplateLanguage {
    Ja,
    En,
}

impl TemplateLanguage {
    /// From a language tag such as `ja-JP`. English is the fallback.
    pub fn from_tag(tag: &str) -> Self {
        let primary = tag.split(['-', '_']).next().unwrap_or_default();
        if primary.trim().eq_ignore_ascii_case("ja") {
            Self::Ja
        } else {
            Self::En
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BuiltinTemplate {
    /// `issue-management-ja`. Never starts with `tpl_`.
    pub id: String,
    pub language: TemplateLanguage,
    /// Raise it, and `updated_at`, when anything below changes.
    pub revision: u32,
    pub updated_at: DateTime<Utc>,
    pub title: String,
    pub description: String,
    pub category: TemplateCategory,
    pub manifest: TemplateManifest,
}

macro_rules! template {
    ($name:literal) => {
        serde_json::from_str(include_str!(concat!(
            "../../../templates/",
            $name,
            ".json"
        )))
        .expect(concat!("built-in template ", $name))
    };
}

static BUILTIN_TEMPLATES: Lazy<Vec<BuiltinTemplate>> = Lazy::new(|| {
    vec![
        template!("issue-management.ja"),
        template!("issue-management.en"),
        template!("crm.ja"),
        template!("crm.en"),
        template!("meetings-and-decisions.ja"),
        template!("meetings-and-decisions.en"),
    ]
});

/// In display order.
pub fn builtin_templates(
    language: TemplateLanguage,
) -> impl Iterator<Item = &'static BuiltinTemplate> {
    BUILTIN_TEMPLATES
        .iter()
        .filter(move |template| template.language == language)
}

pub fn builtin_template(id: &str) -> Option<&'static BuiltinTemplate> {
    BUILTIN_TEMPLATES.iter().find(|template| template.id == id)
}
