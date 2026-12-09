use super::defaults;
use super::types::Template;
use std::path::{Path, PathBuf};
use log::{debug, info, warn};
use once_cell::sync::Lazy;
use std::sync::RwLock;

// Global storage for the bundled templates directory path
static BUNDLED_TEMPLATES_DIR: Lazy<RwLock<Option<PathBuf>>> = Lazy::new(|| RwLock::new(None));

/// Set the bundled templates directory path (called once at app startup)
pub fn set_bundled_templates_dir(path: PathBuf) {
    info!("Bundled templates directory set to: {:?}", path);
    if let Ok(mut dir) = BUNDLED_TEMPLATES_DIR.write() {
        *dir = Some(path);
    }
}

/// True for ids made only of ASCII letters, digits, `_` and `-` (1 to 64 of
/// them). Ids become file names, so anything else (a dot, a slash) is refused
/// before it reaches the file system.
pub fn is_valid_template_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Get the user's custom templates directory path
///
/// Returns the platform-specific application data directory for custom templates:
/// - macOS: ~/Library/Application Support/Swaraloka/templates/
/// - Windows: %APPDATA%\Swaraloka\templates\
/// - Linux: ~/.local/share/Swaraloka/templates/
fn get_custom_templates_dir() -> Option<PathBuf> {
    let mut path = dirs::data_dir()?;
    path.push("Swaraloka");
    path.push("templates");
    Some(path)
}

/// Load a template from the bundled resources directory
///
/// # Arguments
/// * `template_id` - Template identifier (without .json extension)
///
/// # Returns
/// The template JSON content if found, None otherwise
fn load_bundled_template(template_id: &str) -> Option<String> {
    if !is_valid_template_id(template_id) {
        return None;
    }
    let bundled_dir = BUNDLED_TEMPLATES_DIR.read().ok()?.clone()?;
    let template_path = bundled_dir.join(format!("{}.json", template_id));

    debug!("Checking for bundled template at: {:?}", template_path);

    match std::fs::read_to_string(&template_path) {
        Ok(content) => {
            info!("Loaded bundled template '{}' from {:?}", template_id, template_path);
            Some(content)
        }
        Err(e) => {
            debug!("No bundled template '{}' found: {}", template_id, e);
            None
        }
    }
}

/// Load a template from the user's custom templates directory
///
/// # Arguments
/// * `template_id` - Template identifier (without .json extension)
///
/// # Returns
/// The template JSON content if found, None otherwise
fn load_custom_template(template_id: &str) -> Option<String> {
    if !is_valid_template_id(template_id) {
        return None;
    }
    let custom_dir = get_custom_templates_dir()?;
    let template_path = custom_dir.join(format!("{}.json", template_id));

    debug!("Checking for custom template at: {:?}", template_path);

    match std::fs::read_to_string(&template_path) {
        Ok(content) => {
            info!("Loaded custom template '{}' from {:?}", template_id, template_path);
            Some(content)
        }
        Err(e) => {
            debug!("No custom template '{}' found: {}", template_id, e);
            None
        }
    }
}

/// Load and parse a template by identifier
///
/// This function implements a fallback strategy:
/// 1. Check user's custom templates directory
/// 2. Check bundled resources directory (app templates)
/// 3. Fall back to built-in embedded templates
/// 4. Return error if not found in any location
///
/// # Arguments
/// * `template_id` - Template identifier (e.g., "daily_standup", "standard_meeting")
///
/// # Returns
/// Parsed and validated Template struct
pub fn get_template(template_id: &str) -> Result<Template, String> {
    info!("Loading template: {}", template_id);
    if !is_valid_template_id(template_id) {
        return Err(format!("'{}' is not a valid template id", template_id));
    }

    // Try custom template first, then bundled, then built-in
    let json_content = if let Some(custom_content) = load_custom_template(template_id) {
        debug!("Using custom template for '{}'", template_id);
        custom_content
    } else if let Some(bundled_content) = load_bundled_template(template_id) {
        debug!("Using bundled template for '{}'", template_id);
        bundled_content
    } else if let Some(builtin_content) = defaults::get_builtin_template(template_id) {
        debug!("Using built-in template for '{}'", template_id);
        builtin_content.to_string()
    } else {
        return Err(format!(
            "Template '{}' not found. Available templates: {}",
            template_id,
            list_template_ids().join(", ")
        ));
    };

    // Parse and validate
    validate_and_parse_template(&json_content)
}

/// Validate and parse template JSON
///
/// # Arguments
/// * `json_content` - Raw JSON string
///
/// # Returns
/// Parsed and validated Template struct
pub fn validate_and_parse_template(json_content: &str) -> Result<Template, String> {
    let template: Template = serde_json::from_str(json_content)
        .map_err(|e| format!("Failed to parse template JSON: {}", e))?;

    template.validate()?;

    Ok(template)
}

/// List all available template identifiers
///
/// Returns a combined list of:
/// - Built-in template IDs
/// - Bundled template IDs (from app resources)
/// - Custom template IDs (from user's data directory)
pub fn list_template_ids() -> Vec<String> {
    let mut ids: Vec<String> = defaults::list_builtin_template_ids()
        .into_iter()
        .map(|s| s.to_string())
        .collect();

    // Add bundled templates if directory is set
    if let Ok(bundled_dir_lock) = BUNDLED_TEMPLATES_DIR.read() {
        if let Some(bundled_dir) = bundled_dir_lock.as_ref() {
            if bundled_dir.exists() {
                match std::fs::read_dir(bundled_dir) {
                    Ok(entries) => {
                        for entry in entries.flatten() {
                            if let Some(filename) = entry.file_name().to_str() {
                                if filename.ends_with(".json") {
                                    let id = filename.trim_end_matches(".json").to_string();
                                    if is_valid_template_id(&id) && !ids.contains(&id) {
                                        ids.push(id);
                                    }
                                }
                            }
                        }
                    }
                    Err(e) => {
                        warn!("Failed to read bundled templates directory: {}", e);
                    }
                }
            }
        }
    }

    // Add custom templates if directory exists
    if let Some(custom_dir) = get_custom_templates_dir() {
        if custom_dir.exists() {
            match std::fs::read_dir(&custom_dir) {
                Ok(entries) => {
                    for entry in entries.flatten() {
                        if let Some(filename) = entry.file_name().to_str() {
                            if filename.ends_with(".json") {
                                let id = filename.trim_end_matches(".json").to_string();
                                if is_valid_template_id(&id) && !ids.contains(&id) {
                                    ids.push(id);
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    warn!("Failed to read custom templates directory: {}", e);
                }
            }
        }
    }

    ids.sort();
    ids
}

/// List all available templates with their metadata
///
/// Returns a list of (id, name, description) tuples
pub fn list_templates() -> Vec<(String, String, String)> {
    let mut templates = Vec::new();

    for id in list_template_ids() {
        match get_template(&id) {
            Ok(template) => {
                templates.push((id, template.name, template.description));
            }
            Err(e) => {
                warn!("Failed to load template '{}': {}", id, e);
            }
        }
    }

    templates
}

/// True when the app ships a template with this id (embedded or bundled).
pub fn is_builtin_template(template_id: &str) -> bool {
    defaults::get_builtin_template(template_id).is_some()
        || load_bundled_template(template_id).is_some()
}

/// True when the user's templates folder has a template with this id: one
/// they made, or their edited copy of a built-in template.
pub fn is_custom_template(template_id: &str) -> bool {
    is_valid_template_id(template_id)
        && get_custom_templates_dir()
            .map(|dir| dir.join(format!("{}.json", template_id)).is_file())
            .unwrap_or(false)
}

/// Longest name, description, section title, instruction and item format a
/// saved template may have, and most sections. Every section ends up in the
/// summary prompt, so these keep it a sensible size.
const MAX_NAME: usize = 80;
const MAX_DESCRIPTION: usize = 300;
const MAX_SECTIONS: usize = 20;
const MAX_TITLE: usize = 80;
const MAX_INSTRUCTION: usize = 1_000;
const MAX_ITEM_FORMAT: usize = 500;

/// The template with surrounding spaces trimmed and empty item formats
/// removed, or why it can't be saved.
pub fn prepare_for_saving(template: &Template) -> Result<Template, String> {
    fn too_long(what: &str, text: &str, max: usize) -> Result<(), String> {
        if text.chars().count() > max {
            Err(format!("{} can be at most {} characters", what, max))
        } else {
            Ok(())
        }
    }
    let mut t = template.clone();
    t.name = t.name.trim().to_string();
    t.description = t.description.trim().to_string();
    too_long("The name", &t.name, MAX_NAME)?;
    too_long("The description", &t.description, MAX_DESCRIPTION)?;
    if t.sections.len() > MAX_SECTIONS {
        return Err(format!(
            "A template can have at most {} sections",
            MAX_SECTIONS
        ));
    }
    for section in &mut t.sections {
        section.title = section.title.trim().to_string();
        section.instruction = section.instruction.trim().to_string();
        section.item_format = section
            .item_format
            .take()
            .or(section.example_item_format.take())
            .map(|f| f.trim().to_string())
            .filter(|f| !f.is_empty());
        section.example_item_format = None;
        too_long("A section title", &section.title, MAX_TITLE)?;
        too_long(
            "A section instruction",
            &section.instruction,
            MAX_INSTRUCTION,
        )?;
        if let Some(format) = &section.item_format {
            too_long("An item format", format, MAX_ITEM_FORMAT)?;
        }
    }
    t.validate()?;
    Ok(t)
}

/// A new id for a template called `name`: its letters and digits in lower
/// case, joined by `_`, made unique against `taken`.
pub fn new_template_id(name: &str, taken: &[String]) -> String {
    let mut base = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            base.push(c.to_ascii_lowercase());
        } else if !base.is_empty() && !base.ends_with('_') {
            base.push('_');
        }
    }
    let mut base: String = base.trim_end_matches('_').chars().take(48).collect();
    if base.is_empty() {
        base = "template".to_string();
    }
    let mut id = base.clone();
    let mut n = 2;
    // File names ignore case on macOS and Windows, so ids that differ only in case clash.
    while taken.iter().any(|t| t.eq_ignore_ascii_case(&id)) {
        id = format!("{}_{}", base, n);
        n += 1;
    }
    id
}

fn write_template_file(dir: &Path, template_id: &str, template: &Template) -> Result<(), String> {
    if !is_valid_template_id(template_id) {
        return Err(format!("'{}' is not a valid template id", template_id));
    }
    std::fs::create_dir_all(dir)
        .map_err(|e| format!("Couldn't create the templates folder: {}", e))?;
    let json = serde_json::to_string_pretty(template)
        .map_err(|e| format!("Couldn't save the template: {}", e))?;
    // Write a temporary file first, so a failed write never leaves a broken template.
    let path = dir.join(format!("{}.json", template_id));
    let temp = dir.join(format!(".{}.json.tmp", template_id));
    std::fs::write(&temp, json).map_err(|e| format!("Couldn't save the template: {}", e))?;
    std::fs::rename(&temp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&temp);
        format!("Couldn't save the template: {}", e)
    })
}

fn remove_template_file(dir: &Path, template_id: &str) -> Result<(), String> {
    if !is_valid_template_id(template_id) {
        return Err(format!("'{}' is not a valid template id", template_id));
    }
    std::fs::remove_file(dir.join(format!("{}.json", template_id)))
        .map_err(|e| format!("Couldn't delete the template: {}", e))
}

/// Saves `template` to the user's templates folder under `template_id`. For a
/// built-in id this stores an edited copy that replaces the built-in one.
pub fn save_custom_template(template_id: &str, template: &Template) -> Result<Template, String> {
    let template = prepare_for_saving(template)?;
    let dir = get_custom_templates_dir().ok_or("Couldn't find the templates folder")?;
    write_template_file(&dir, template_id, &template)?;
    info!("Saved custom template '{}'", template_id);
    Ok(template)
}

/// Deletes the user's template `template_id`. For an edited built-in template
/// this brings back the original.
pub fn delete_custom_template(template_id: &str) -> Result<(), String> {
    let dir = get_custom_templates_dir().ok_or("Couldn't find the templates folder")?;
    remove_template_file(&dir, template_id)?;
    info!("Deleted custom template '{}'", template_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_get_builtin_template() {
        let template = get_template("daily_standup");
        assert!(template.is_ok());

        let template = template.unwrap();
        assert_eq!(template.name, "Daily Standup");
        assert!(!template.sections.is_empty());
    }

    #[test]
    fn test_get_nonexistent_template() {
        let result = get_template("nonexistent_template");
        assert!(result.is_err());
    }

    #[test]
    fn test_list_template_ids() {
        let ids = list_template_ids();
        assert!(ids.contains(&"daily_standup".to_string()));
        assert!(ids.contains(&"standard_meeting".to_string()));
    }

    #[test]
    fn test_validate_invalid_json() {
        let result = validate_and_parse_template("invalid json");
        assert!(result.is_err());
    }

    #[test]
    fn template_ids_cannot_leave_the_templates_folder() {
        assert!(is_valid_template_id("daily_standup"));
        assert!(is_valid_template_id("Team-Sync_2"));
        for bad in ["", "../secrets", "a/b", "a\\b", "x.json", "with space", "é"] {
            assert!(!is_valid_template_id(bad), "{bad}");
        }
        assert!(get_template("../standard_meeting").is_err());
        let dir = std::env::temp_dir();
        assert!(remove_template_file(&dir, "../x").is_err());
    }

    fn sample(name: &str) -> Template {
        validate_and_parse_template(defaults::STANDARD_MEETING)
            .map(|mut t| {
                t.name = name.to_string();
                t
            })
            .unwrap()
    }

    #[test]
    fn new_ids_are_readable_and_unique() {
        let taken = vec!["client_call".to_string(), "client_call_2".to_string()];
        assert_eq!(new_template_id("Client call", &taken), "client_call_3");
        assert_eq!(new_template_id("  1:1 / Review!  ", &[]), "1_1_review");
        assert_eq!(new_template_id("週次", &[]), "template");
        // A hand-made "Client_Call.json" is the same file on macOS and Windows.
        assert_eq!(
            new_template_id("Client call", &["Client_Call".to_string()]),
            "client_call_2"
        );
    }

    #[test]
    fn saving_trims_and_checks_limits() {
        let mut t = sample("  Client call  ");
        t.sections[0].item_format = Some("   ".to_string());
        let saved = prepare_for_saving(&t).unwrap();
        assert_eq!(saved.name, "Client call");
        assert_eq!(saved.sections[0].item_format, None);

        let mut long = sample("x");
        long.sections[0].instruction = "a".repeat(1_001);
        assert!(prepare_for_saving(&long).is_err());

        let mut empty = sample("x");
        empty.sections.clear();
        assert!(prepare_for_saving(&empty).is_err());
    }

    #[test]
    fn saved_templates_are_written_whole_and_can_be_removed() {
        let dir = std::env::temp_dir().join(format!("swaraloka-templates-{}", std::process::id()));
        let t = prepare_for_saving(&sample("Client call")).unwrap();
        write_template_file(&dir, "client_call", &t).unwrap();
        let written = std::fs::read_to_string(dir.join("client_call.json")).unwrap();
        assert_eq!(
            validate_and_parse_template(&written).unwrap().name,
            "Client call"
        );
        assert!(!dir.join(".client_call.json.tmp").exists());
        remove_template_file(&dir, "client_call").unwrap();
        assert!(remove_template_file(&dir, "client_call").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
