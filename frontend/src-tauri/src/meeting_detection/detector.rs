//! Deciding when to offer a recording: which other apps are using the microphone, what to
//! call them, and when one has used it long enough to count as a call. Pure functions; the
//! platform code that lists the apps is in `platform.rs`.

use std::collections::{HashMap, HashSet};

/// Another app that has the microphone open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MicUser {
    /// Stable for one app: a bundle ID, an executable name or a package name.
    pub key: String,
    /// What to call it, like "Zoom".
    pub name: String,
}

/// Checks in a row an app must hold the microphone before a recording is offered, so a
/// short dictation or a sound check doesn't count.
const CHECKS_BEFORE_OFFER: u8 = 2;

/// Remembers which apps are using the microphone and which were already offered.
#[derive(Debug, Default)]
pub struct Detector {
    seen: HashMap<String, u8>,
    handled: HashSet<String>,
}

impl Detector {
    /// Takes the apps using the microphone now. Returns the app to offer a recording for,
    /// at most once per call: an app is offered again only after it lets go of the microphone.
    /// Apps already using it when a recording runs are treated as handled.
    pub fn update(&mut self, users: &[MicUser], recording: bool) -> Option<MicUser> {
        let present: HashSet<&str> = users.iter().map(|u| u.key.as_str()).collect();
        self.seen.retain(|key, _| present.contains(key.as_str()));
        self.handled.retain(|key| present.contains(key.as_str()));
        if recording {
            self.handled.extend(present.iter().map(|k| k.to_string()));
            self.seen.clear();
            return None;
        }
        let mut offer = None;
        for user in users {
            if self.handled.contains(&user.key) {
                continue;
            }
            let count = self.seen.entry(user.key.clone()).or_insert(0);
            *count = count.saturating_add(1);
            if *count >= CHECKS_BEFORE_OFFER && offer.is_none() {
                offer = Some(user.clone());
            }
        }
        if let Some(user) = &offer {
            self.handled.insert(user.key.clone());
            self.seen.remove(&user.key);
        }
        offer
    }
}

/// Apps whose names are known, by the start of their macOS bundle ID or their Windows
/// executable or package name, lowercase.
const KNOWN: &[(&str, &str)] = &[
    ("us.zoom.", "Zoom"),
    ("zoom", "Zoom"),
    ("com.microsoft.teams", "Microsoft Teams"),
    ("ms-teams", "Microsoft Teams"),
    ("msteams_", "Microsoft Teams"),
    ("teams", "Microsoft Teams"),
    ("com.cisco.webex", "Webex"),
    ("cisco-systems.spark", "Webex"),
    ("webex", "Webex"),
    ("ciscocollabhost", "Webex"),
    ("atmgr", "Webex"),
    ("com.tinyspeck.slackmacgap", "Slack"),
    ("slack", "Slack"),
    ("com.hnc.discord", "Discord"),
    ("discord", "Discord"),
    ("com.apple.facetime", "FaceTime"),
    ("com.apple.avconferenced", "FaceTime"),
    ("com.skype.", "Skype"),
    ("microsoft.skypeapp", "Skype"),
    ("skype", "Skype"),
    ("net.whatsapp.", "WhatsApp"),
    ("5319275a.whatsappdesktop", "WhatsApp"),
    ("whatsapp", "WhatsApp"),
    ("org.whispersystems.signal", "Signal"),
    ("signal", "Signal"),
    ("ru.keepcoder.telegram", "Telegram"),
    ("telegram", "Telegram"),
    ("com.google.chrome", "Google Chrome"),
    ("chrome", "Google Chrome"),
    ("com.microsoft.edgemac", "Microsoft Edge"),
    ("msedge", "Microsoft Edge"),
    ("org.mozilla.firefox", "Firefox"),
    ("firefox", "Firefox"),
    ("com.brave.browser", "Brave"),
    ("brave", "Brave"),
    ("company.thebrowser.browser", "Arc"),
    ("arc", "Arc"),
    ("com.operasoftware.", "Opera"),
    ("opera", "Opera"),
    ("com.vivaldi.", "Vivaldi"),
    ("vivaldi", "Vivaldi"),
    // Safari captures audio in WebKit's GPU process.
    ("com.apple.webkit.gpu", "Safari"),
    ("com.apple.safari", "Safari"),
];

/// System services that listen for a moment (Siri, dictation) and aren't calls.
const IGNORED: &[&str] = &[
    "com.apple.corespeechd",
    "com.apple.assistantd",
    "com.apple.siri",
    "com.apple.speechrecognitioncore",
    "com.apple.dictation",
    "com.apple.accessibility.heard",
    "com.apple.voicememos",
    "microsoft.windowssoundrecorder",
    "soundrecorder",
    "pavucontrol",
    "org.pulseaudio.pavucontrol",
];

/// The name of a known app, by its key.
pub fn known_name(key: &str) -> Option<&'static str> {
    let key = key.to_lowercase();
    KNOWN
        .iter()
        .find(|(prefix, _)| {
            if prefix.ends_with('.') || prefix.ends_with('_') || prefix.contains('.') {
                key.starts_with(prefix)
            } else {
                // Executable and binary names must match whole, so "arc" isn't "archive".
                key == *prefix
            }
        })
        .map(|(_, name)| *name)
}

pub fn is_ignored(key: &str) -> bool {
    let key = key.to_lowercase();
    IGNORED.iter().any(|ignored| key.starts_with(ignored))
}

/// "Zoom.exe" → "zoom".
fn exe_stem(file: &str) -> String {
    let lower = file.to_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// Apps using the microphone now, from
/// `reg query HKCU\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone /s`.
/// Windows keeps a key per app there; `LastUsedTimeStop` is 0 while the app has the
/// microphone open. Desktop apps sit under `NonPackaged`, named by their path with `#` for
/// `\`; Store apps by their package name. `own_exe` is this app's executable file name.
pub fn parse_windows_consent(output: &str, own_exe: &str) -> Vec<MicUser> {
    let own = exe_stem(own_exe);
    let mut out: Vec<MicUser> = vec![];
    let mut key: Option<String> = None;
    let (mut start, mut stop) = (None::<u64>, None::<u64>);
    let finish =
        |key: &Option<String>, start: Option<u64>, stop: Option<u64>, out: &mut Vec<MicUser>| {
            let (Some(path), Some(start), Some(0)) = (key, start, stop) else {
                return;
            };
            if start == 0 {
                return;
            }
            let last = path.rsplit('\\').next().unwrap_or(path);
            let (app_key, fallback) = if path.contains("\\NonPackaged\\") {
                let file = last.rsplit('#').next().unwrap_or(last);
                let stem = exe_stem(file);
                (
                    stem.clone(),
                    file.strip_suffix(".exe")
                        .or(file.strip_suffix(".EXE"))
                        .unwrap_or(file)
                        .to_string(),
                )
            } else {
                // "Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe" → "WindowsSoundRecorder".
                let package = last.split('_').next().unwrap_or(last);
                (
                    last.to_lowercase(),
                    package.rsplit('.').next().unwrap_or(package).to_string(),
                )
            };
            if app_key.is_empty()
                || app_key == own
                || is_ignored(&app_key)
                || out.iter().any(|u| u.key == app_key)
            {
                return;
            }
            let name = known_name(&app_key).map(str::to_string).unwrap_or(fallback);
            out.push(MicUser { key: app_key, name });
        };
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("HKEY_") {
            finish(&key, start, stop, &mut out);
            let is_app = !trimmed.ends_with("\\microphone") && !trimmed.ends_with("\\NonPackaged");
            key = is_app.then(|| trimmed.to_string());
            start = None;
            stop = None;
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let (Some(name), Some("REG_QWORD"), Some(value)) =
            (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let value = u64::from_str_radix(value.trim_start_matches("0x"), 16).ok();
        match name {
            "LastUsedTimeStart" => start = value,
            "LastUsedTimeStop" => stop = value,
            _ => {}
        }
    }
    finish(&key, start, stop, &mut out);
    out
}

/// Apps recording from a microphone now, from `LC_ALL=C pactl list source-outputs`.
/// Paused (corked) streams and this app's own stream (`own_pid`) don't count.
pub fn parse_pactl_source_outputs(output: &str, own_pid: u32) -> Vec<MicUser> {
    let mut out: Vec<MicUser> = vec![];
    for block in output.split("Source Output #").skip(1) {
        let mut corked = false;
        let (mut name, mut binary, mut pid, mut id) = (None, None, None, None);
        for line in block.lines() {
            let line = line.trim();
            if line == "Corked: yes" {
                corked = true;
            }
            if let Some((prop, value)) = line.split_once(" = ") {
                let value = value.trim_matches('"').to_string();
                match prop {
                    "application.name" => name = Some(value),
                    "application.process.binary" => binary = Some(value),
                    "application.process.id" => pid = value.parse::<u32>().ok(),
                    "application.id" => id = Some(value),
                    _ => {}
                }
            }
        }
        if corked || pid == Some(own_pid) {
            continue;
        }
        let Some(key) = binary
            .clone()
            .or_else(|| id.clone())
            .or_else(|| name.clone())
        else {
            continue;
        };
        let key = key.to_lowercase();
        if is_ignored(&key)
            || id.as_deref().is_some_and(is_ignored)
            || out.iter().any(|u| u.key == key)
        {
            continue;
        }
        let name = known_name(&key)
            .map(str::to_string)
            .or(name)
            .unwrap_or_else(|| key.clone());
        out.push(MicUser { key, name });
    }
    out
}

/// A macOS app by its bundle ID and the name macOS gives it, if any. Helper processes
/// (like Chrome's) have no name of their own, so known bundle IDs come first.
pub fn mac_user(bundle_id: &str, localized_name: Option<&str>) -> Option<MicUser> {
    if bundle_id.is_empty() || is_ignored(bundle_id) {
        return None;
    }
    let name = known_name(bundle_id)
        .map(str::to_string)
        .or_else(|| localized_name.filter(|n| !n.is_empty()).map(str::to_string))
        .unwrap_or_else(|| bundle_id.to_string());
    // Every helper of one app counts as that app.
    let key = match known_name(bundle_id) {
        Some(known) => known.to_lowercase(),
        None => bundle_id.to_lowercase(),
    };
    Some(MicUser { key, name })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(key: &str) -> MicUser {
        MicUser {
            key: key.into(),
            name: key.into(),
        }
    }

    #[test]
    fn offers_once_after_two_checks() {
        let mut d = Detector::default();
        assert_eq!(d.update(&[user("zoom")], false), None);
        assert_eq!(d.update(&[user("zoom")], false), Some(user("zoom")));
        assert_eq!(d.update(&[user("zoom")], false), None);
        assert_eq!(d.update(&[user("zoom")], false), None);
    }

    #[test]
    fn offers_again_after_the_app_lets_go() {
        let mut d = Detector::default();
        d.update(&[user("zoom")], false);
        assert!(d.update(&[user("zoom")], false).is_some());
        assert_eq!(d.update(&[], false), None);
        assert_eq!(d.update(&[user("zoom")], false), None);
        assert!(d.update(&[user("zoom")], false).is_some());
    }

    #[test]
    fn a_short_use_is_not_a_call() {
        let mut d = Detector::default();
        assert_eq!(d.update(&[user("zoom")], false), None);
        assert_eq!(d.update(&[], false), None);
        assert_eq!(d.update(&[user("zoom")], false), None);
    }

    #[test]
    fn apps_in_use_during_a_recording_are_not_offered_after_it() {
        let mut d = Detector::default();
        d.update(&[user("zoom")], false);
        assert_eq!(d.update(&[user("zoom")], true), None);
        assert_eq!(d.update(&[user("zoom")], false), None);
        assert_eq!(d.update(&[user("zoom")], false), None);
        // A new app during the same time is still offered.
        assert_eq!(d.update(&[user("zoom"), user("slack")], false), None);
        assert_eq!(
            d.update(&[user("zoom"), user("slack")], false),
            Some(user("slack"))
        );
    }

    #[test]
    fn one_offer_per_check() {
        let mut d = Detector::default();
        d.update(&[user("a"), user("b")], false);
        assert_eq!(d.update(&[user("a"), user("b")], false), Some(user("a")));
        assert_eq!(d.update(&[user("a"), user("b")], false), Some(user("b")));
        assert_eq!(d.update(&[user("a"), user("b")], false), None);
    }

    #[test]
    fn names_known_apps() {
        assert_eq!(known_name("us.zoom.xos"), Some("Zoom"));
        assert_eq!(
            known_name("com.google.Chrome.helper"),
            Some("Google Chrome")
        );
        assert_eq!(known_name("ms-teams"), Some("Microsoft Teams"));
        assert_eq!(known_name("MSTeams_8wekyb3d8bbwe"), Some("Microsoft Teams"));
        assert_eq!(known_name("arc"), Some("Arc"));
        assert_eq!(known_name("archive"), None);
        assert_eq!(known_name("zoomit"), None);
    }

    #[test]
    fn reads_windows_consent_store() {
        let output = r"
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone
    Value    REG_SZ    Allow

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\MSTeams_8wekyb3d8bbwe
    Value    REG_SZ    Allow
    LastUsedTimeStart    REG_QWORD    0x1db5c2f8a1b2c3d
    LastUsedTimeStop    REG_QWORD    0x0

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe
    LastUsedTimeStart    REG_QWORD    0x1db5c2f8a1b2c3d
    LastUsedTimeStop    REG_QWORD    0x0

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged\C:#Users#a#AppData#Roaming#Zoom#bin#Zoom.exe
    LastUsedTimeStart    REG_QWORD    0x1db5c2f8a1b2c3d
    LastUsedTimeStop    REG_QWORD    0x0

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged\C:#Program Files#Google#Chrome#Application#chrome.exe
    LastUsedTimeStart    REG_QWORD    0x1db5c2f8a1b2c3d
    LastUsedTimeStop    REG_QWORD    0x1db5c2f8a1b9999

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged\C:#Program Files#Swaraloka#swaraloka.exe
    LastUsedTimeStart    REG_QWORD    0x1db5c2f8a1b2c3d
    LastUsedTimeStop    REG_QWORD    0x0

HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone\NonPackaged\C:#Tools#MyCaller.exe
    LastUsedTimeStart    REG_QWORD    0x1db5c2f8a1b2c3d
    LastUsedTimeStop    REG_QWORD    0x0

End of search: 12 match(es) found.
";
        let users = parse_windows_consent(output, "Swaraloka.exe");
        assert_eq!(
            users,
            vec![
                MicUser {
                    key: "msteams_8wekyb3d8bbwe".into(),
                    name: "Microsoft Teams".into()
                },
                MicUser {
                    key: "zoom".into(),
                    name: "Zoom".into()
                },
                MicUser {
                    key: "mycaller".into(),
                    name: "MyCaller".into()
                },
            ]
        );
        assert!(parse_windows_consent("", "swaraloka.exe").is_empty());
    }

    #[test]
    fn reads_pactl_source_outputs() {
        let output = r#"Source Output #12
	Driver: protocol-native.c
	Corked: no
	Properties:
		application.name = "Firefox"
		application.process.binary = "firefox"
		application.process.id = "4242"
Source Output #13
	Corked: yes
	Properties:
		application.name = "Zoom"
		application.process.binary = "zoom"
		application.process.id = "77"
Source Output #14
	Corked: no
	Properties:
		application.name = "Swaraloka"
		application.process.binary = "swaraloka"
		application.process.id = "1000"
Source Output #15
	Corked: no
	Properties:
		application.name = "PulseAudio Volume Control"
		application.id = "org.PulseAudio.pavucontrol"
		application.process.binary = "pavucontrol"
		application.process.id = "88"
Source Output #16
	Corked: no
	Properties:
		application.name = "Talky"
		application.process.binary = "talky-bin"
		application.process.id = "99"
"#;
        let users = parse_pactl_source_outputs(output, 1000);
        assert_eq!(
            users,
            vec![
                MicUser {
                    key: "firefox".into(),
                    name: "Firefox".into()
                },
                MicUser {
                    key: "talky-bin".into(),
                    name: "Talky".into()
                },
            ]
        );
    }

    #[test]
    fn names_mac_apps_and_groups_helpers() {
        let chrome = mac_user("com.google.Chrome.helper", None).unwrap();
        assert_eq!(chrome.name, "Google Chrome");
        assert_eq!(
            chrome.key,
            mac_user("com.google.Chrome", Some("Google Chrome"))
                .unwrap()
                .key
        );
        assert_eq!(
            mac_user("com.example.caller", Some("Caller")).unwrap().name,
            "Caller"
        );
        assert_eq!(
            mac_user("com.example.caller", None).unwrap().name,
            "com.example.caller"
        );
        assert!(mac_user("com.apple.corespeechd", None).is_none());
        assert!(mac_user("", Some("x")).is_none());
    }
}
