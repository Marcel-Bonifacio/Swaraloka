//! Saving a meeting as Markdown or Word, and printing it (which is how a PDF is
//! made: the system print dialog can save as PDF).

pub mod docx;

use log::{info, warn};
use tauri::{AppHandle, Runtime, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const MAX_FILE_NAME_CHARS: usize = 80;

/// A file name from the meeting title, without characters that file systems
/// reject. Falls back to "Meeting".
pub fn file_name_for(title: &str, extension: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    let mut name: String = cleaned
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_FILE_NAME_CHARS)
        .collect();
    name = name
        .trim_matches(|c: char| c == '.' || c.is_whitespace())
        .to_string();
    if name.is_empty() {
        name = "Meeting".to_string();
    }
    format!("{}.{}", name, extension)
}

/// Asks where to save the meeting, then writes it there as Markdown
/// (`format` "markdown") or Word (`format` "docx"). Returns the saved path, or
/// `None` when the save dialog was cancelled.
#[tauri::command]
pub async fn api_export_meeting<R: Runtime>(
    app: AppHandle<R>,
    title: String,
    markdown: String,
    format: String,
) -> Result<Option<String>, String> {
    let (extension, filter_name) = match format.as_str() {
        "markdown" => ("md", "Markdown"),
        "docx" => ("docx", "Word document"),
        other => return Err(format!("Unknown export format: {}", other)),
    };
    let contents = if extension == "docx" {
        docx::markdown_to_docx(&markdown, &title)?
    } else {
        markdown.into_bytes()
    };

    let file_name = file_name_for(&title, extension);
    let dialog_app = app.clone();
    let picked = tokio::task::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .set_file_name(file_name)
            .add_filter(filter_name, &[extension])
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("The save dialog failed: {}", e))?;

    let Some(picked) = picked else {
        return Ok(None);
    };
    let mut path = picked
        .into_path()
        .map_err(|e| format!("Couldn't use that location: {}", e))?;
    let has_extension = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(extension));
    if !has_extension {
        // Some save dialogs (GTK on Linux) don't add the extension. Add it, but
        // never overwrite a file the dialog didn't ask about.
        let mut name = path.file_name().unwrap_or_default().to_os_string();
        name.push(format!(".{}", extension));
        path.set_file_name(name);
        if path.exists() {
            return Err(format!(
                "A file named \"{}\" already exists. Choose another name.",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
    }
    std::fs::write(&path, contents).map_err(|e| {
        warn!("Export write failed: {}", e);
        format!("Couldn't save the file: {}", e)
    })?;
    info!("Meeting exported as {}", extension);
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Opens the system print dialog for the current window. The page shows only
/// the export while it is printing.
#[tauri::command]
pub async fn api_print_window<R: Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
    window
        .print()
        .map_err(|e| format!("Couldn't open the print dialog: {}", e))
}

#[cfg(test)]
mod tests {
    use super::file_name_for;

    #[test]
    fn file_names_come_from_the_title() {
        assert_eq!(file_name_for("Weekly sync", "md"), "Weekly sync.md");
        assert_eq!(
            file_name_for("Q3: plan / review?", "docx"),
            "Q3- plan - review-.docx"
        );
        assert_eq!(file_name_for("  ...  ", "md"), "Meeting.md");
        assert_eq!(file_name_for("", "md"), "Meeting.md");
        assert_eq!(file_name_for("会议\n记录", "md"), "会议 记录.md");
        assert_eq!(file_name_for(&"a".repeat(200), "md").len(), 83);
    }
}
