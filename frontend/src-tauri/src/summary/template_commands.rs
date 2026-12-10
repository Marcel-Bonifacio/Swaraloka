use crate::summary::templates;
use serde::{Deserialize, Serialize};
use tauri::Runtime;
use log::{info, warn};

/// Template metadata for UI display
#[derive(Debug, Serialize, Deserialize)]
pub struct TemplateInfo {
    /// Template identifier (e.g., "daily_standup", "standard_meeting")
    pub id: String,

    /// Display name for the template
    pub name: String,

    /// Brief description of the template's purpose
    pub description: String,

    /// True when the template is in the user's templates folder (one they
    /// made, or their edited copy of a built-in template).
    pub custom: bool,

    /// True when the app ships a template with this id. With `custom`, the
    /// user's copy replaces it until they restore the original.
    pub builtin: bool,
}

impl TemplateInfo {
    fn new(id: String, name: String, description: String) -> Self {
        Self {
            custom: templates::is_custom_template(&id),
            builtin: templates::is_builtin_template(&id),
            id,
            name,
            description,
        }
    }
}

/// A whole template, for the template editor.
#[derive(Debug, Serialize, Deserialize)]
pub struct EditableTemplate {
    #[serde(flatten)]
    pub info: TemplateInfo,
    pub sections: Vec<templates::TemplateSection>,
}

/// Detailed template structure for preview/debugging
#[derive(Debug, Serialize, Deserialize)]
pub struct TemplateDetails {
    /// Template identifier
    pub id: String,

    /// Display name
    pub name: String,

    /// Description
    pub description: String,

    /// List of section titles in order
    pub sections: Vec<String>,
}

/// Lists all available templates
///
/// Returns templates from both built-in (embedded) and custom (user data directory) sources.
/// Templates are automatically discovered - no code changes needed to add new templates.
///
/// # Returns
/// Vector of TemplateInfo with id, name, and description for each template
#[tauri::command]
pub async fn api_list_templates<R: Runtime>(
    _app: tauri::AppHandle<R>,
) -> Result<Vec<TemplateInfo>, String> {
    info!("api_list_templates called");

    let templates = templates::list_templates();

    let template_infos: Vec<TemplateInfo> = templates
        .into_iter()
        .map(|(id, name, description)| TemplateInfo::new(id, name, description))
        .collect();

    info!("Found {} available templates", template_infos.len());

    Ok(template_infos)
}

/// Gets detailed information about a specific template
///
/// # Arguments
/// * `template_id` - Template identifier (e.g., "daily_standup")
///
/// # Returns
/// TemplateDetails with full template structure
#[tauri::command]
pub async fn api_get_template_details<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: String,
) -> Result<TemplateDetails, String> {
    info!("api_get_template_details called for template_id: {}", template_id);

    let template = templates::get_template(&template_id)?;

    let section_titles: Vec<String> = template
        .sections
        .iter()
        .map(|section| section.title.clone())
        .collect();

    let details = TemplateDetails {
        id: template_id,
        name: template.name,
        description: template.description,
        sections: section_titles,
    };

    info!("Retrieved template details for '{}'", details.name);

    Ok(details)
}

/// Validates a custom template JSON string
///
/// Useful for template editor UI or validation before saving custom templates
///
/// # Arguments
/// * `template_json` - Raw JSON string of the template
///
/// # Returns
/// Ok(template_name) if valid, Err(error_message) if invalid
#[tauri::command]
pub async fn api_validate_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_json: String,
) -> Result<String, String> {
    info!("api_validate_template called");

    match templates::validate_and_parse_template(&template_json) {
        Ok(template) => {
            info!("Template '{}' validated successfully", template.name);
            Ok(template.name)
        }
        Err(e) => {
            warn!("Template validation failed: {}", e);
            Err(e)
        }
    }
}

/// The whole template `template_id`, for editing.
#[tauri::command]
pub async fn api_get_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: String,
) -> Result<EditableTemplate, String> {
    let template = templates::get_template(&template_id)?;
    Ok(EditableTemplate {
        info: TemplateInfo::new(template_id, template.name, template.description),
        sections: template.sections,
    })
}

/// Saves a template to the user's templates folder. With no `template_id` it
/// is a new template and gets an id made from its name. Saving a built-in id
/// stores an edited copy that replaces the built-in template.
#[tauri::command]
pub async fn api_save_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: Option<String>,
    template: templates::Template,
) -> Result<TemplateInfo, String> {
    let id = match template_id {
        Some(id) => {
            if !templates::is_valid_template_id(&id) {
                return Err(format!("'{}' is not a valid template id", id));
            }
            id
        }
        None => templates::new_template_id(&template.name, &templates::list_template_ids()),
    };
    let saved = templates::save_custom_template(&id, &template)?;
    Ok(TemplateInfo::new(id, saved.name, saved.description))
}

/// Deletes the user's template `template_id`. For an edited built-in template
/// this restores the original.
#[tauri::command]
pub async fn api_delete_template<R: Runtime>(
    _app: tauri::AppHandle<R>,
    template_id: String,
) -> Result<(), String> {
    if !templates::is_custom_template(&template_id) {
        return Err("Only templates you made or edited can be deleted".to_string());
    }
    templates::delete_custom_template(&template_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_list_templates() {
        // This test requires the templates to be embedded/available
        // In a real test environment, you might want to mock the templates module

        // For now, just verify the function compiles and runs
        // You can expand this with more specific assertions
    }

    #[tokio::test]
    async fn test_validate_template_valid() {
        let valid_json = r#"
        {
            "name": "Test Template",
            "description": "A test template",
            "sections": [
                {
                    "title": "Summary",
                    "instruction": "Provide a summary",
                    "format": "paragraph"
                }
            ]
        }"#;

        // Mock app handle would be needed for actual testing
        // For now, test the validation logic directly
        let result = templates::validate_and_parse_template(valid_json);
        assert!(result.is_ok());
    }

    #[tokio::test]
    async fn test_validate_template_invalid() {
        let invalid_json = "invalid json";

        let result = templates::validate_and_parse_template(invalid_json);
        assert!(result.is_err());
    }
}
