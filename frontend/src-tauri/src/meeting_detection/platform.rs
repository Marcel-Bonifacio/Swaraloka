//! Lists the other apps that have the microphone open, on each platform. Nothing here
//! records or reads audio: it asks the system which apps are using the microphone.

use super::detector::MicUser;

/// macOS 14 and later list every app connected to Core Audio and whether it is recording.
/// Earlier versions have no such list, so nothing is detected there.
#[cfg(target_os = "macos")]
pub fn mic_users() -> Vec<MicUser> {
    use cidre::core_audio as ca;
    let own_pid = std::process::id() as i32;
    let Ok(processes) = ca::System::processes() else {
        return vec![];
    };
    let mut out: Vec<MicUser> = vec![];
    for process in processes {
        if !process.is_running_input().unwrap_or(false) {
            continue;
        }
        let Ok(pid) = process.pid() else { continue };
        if pid == own_pid {
            continue;
        }
        let bundle_id = process
            .bundle_id()
            .map(|id| id.to_string())
            .unwrap_or_default();
        let name = cidre::ns::RunningApp::with_pid(pid)
            .and_then(|app| app.localized_name())
            .map(|name| name.to_string());
        if let Some(user) = super::detector::mac_user(&bundle_id, name.as_deref()) {
            if !out.iter().any(|u| u.key == user.key) {
                out.push(user);
            }
        }
    }
    out
}

/// Windows records which apps use the microphone in the privacy settings' consent store.
#[cfg(target_os = "windows")]
pub fn mic_users() -> Vec<MicUser> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    // reg.exe from the system folder, not whatever comes first on the search path.
    let reg = std::env::var_os("SystemRoot")
        .map(|root| {
            std::path::PathBuf::from(root)
                .join("System32")
                .join("reg.exe")
        })
        .unwrap_or_else(|| std::path::PathBuf::from("reg.exe"));
    let output = std::process::Command::new(reg)
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone",
            "/s",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output();
    let Ok(output) = output else { return vec![] };
    let own_exe = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_default();
    super::detector::parse_windows_consent(&String::from_utf8_lossy(&output.stdout), &own_exe)
}

/// PulseAudio and PipeWire list the streams recording from a microphone.
#[cfg(target_os = "linux")]
pub fn mic_users() -> Vec<MicUser> {
    let output = std::process::Command::new("pactl")
        .args(["list", "source-outputs"])
        .env("LC_ALL", "C")
        .output();
    let Ok(output) = output else { return vec![] };
    super::detector::parse_pactl_source_outputs(
        &String::from_utf8_lossy(&output.stdout),
        std::process::id(),
    )
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub fn mic_users() -> Vec<MicUser> {
    vec![]
}
