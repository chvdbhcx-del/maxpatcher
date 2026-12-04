//! Calls: microphone, camera and screen sharing for the Max pages, decided per account.
//!
//! Max calls run inside web.max.ru (WebRTC, getUserMedia / getDisplayMedia), so a call works in
//! Hivo Max as soon as the page gets the device. What each account may use is kept in
//! accounts.json (`Account::media`) and shown in Settings → «Звонки и микрофон»:
//!
//! - «Спрашивать»: Hivo Max shows its own prompt above the page («Разрешить» / «Запретить»),
//!   with «Запомнить для этого аккаунта».
//! - «Разрешить» / «Запретить»: answered without a prompt; a refused request shows a hint with a
//!   button that allows it, so it is always clear where the microphone is switched on.
//!
//! On Windows the decision is taken in our own WebView2 `PermissionRequested` handler (with a
//! deferral while the prompt is open) and is never saved in the WebView2 profile, so accounts.json
//! stays the only place it lives. An answer saved by an older version (WebView2's own prompt) is
//! cleared when the page is created. Screen sharing goes through WebView2's own window picker;
//! «Запретить» turns `getDisplayMedia` off in the page (guard.rs).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    #[default]
    Ask,
    Allow,
    Block,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    Mic,
    Camera,
}

/// What one account may use in calls.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Media {
    pub mic: Access,
    pub camera: Access,
    /// Screen sharing: `Block` turns it off; otherwise WebView2's own picker asks which screen.
    pub screen: Access,
}

impl Default for Media {
    fn default() -> Self {
        Self {
            mic: Access::Ask,
            camera: Access::Ask,
            screen: Access::Allow,
        }
    }
}

impl Media {
    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn get(&self, d: Device) -> Access {
        match d {
            Device::Mic => self.mic,
            Device::Camera => self.camera,
        }
    }

    pub fn set(&mut self, d: Device, a: Access) {
        match d {
            Device::Mic => self.mic = a,
            Device::Camera => self.camera = a,
        }
    }

    pub fn screen_blocked(&self) -> bool {
        self.screen == Access::Block
    }
}

/// A request shown in the prompt above the Max page.
#[derive(Clone, Debug, Serialize)]
pub struct Ask {
    pub id: u64,
    pub account: String,
    pub name: String,
    pub color: String,
    pub device: Device,
    /// Already refused by the account's setting: the prompt only explains and offers to allow.
    pub blocked: bool,
}

/// The pending WebView2 requests (COM objects live on the UI thread only).
#[cfg(windows)]
pub mod win {
    use super::Device;
    use std::cell::RefCell;
    use webview2_com::{
        CoTaskMemPWSTR, IsDocumentPlayingAudioChangedEventHandler,
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2, ICoreWebView2Deferral, ICoreWebView2PermissionRequestedEventArgs,
            ICoreWebView2PermissionRequestedEventArgs3, ICoreWebView2Profile4, ICoreWebView2_13,
            ICoreWebView2_8, COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
            COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
            COREWEBVIEW2_PERMISSION_STATE_DEFAULT, COREWEBVIEW2_PERMISSION_STATE_DENY,
        },
        PermissionRequestedEventHandler, SetPermissionStateCompletedHandler,
    };
    use windows_core::{Interface, BOOL, HSTRING, PWSTR};

    /// What our handler asks the app for one request.
    pub enum Decision {
        Allow,
        Deny,
        /// Wait: the prompt is shown; `answer` finishes it later.
        Wait(u64),
    }

    struct Pending {
        id: u64,
        args: ICoreWebView2PermissionRequestedEventArgs,
        deferral: ICoreWebView2Deferral,
    }

    thread_local! {
        static PENDING: RefCell<Vec<Pending>> = const { RefCell::new(Vec::new()) };
    }

    fn device_of(kind: COREWEBVIEW2_PERMISSION_KIND) -> Option<Device> {
        if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
            Some(Device::Mic)
        } else if kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA {
            Some(Device::Camera)
        } else {
            None
        }
    }

    fn set_state(args: &ICoreWebView2PermissionRequestedEventArgs, allow: bool) {
        unsafe {
            // Never saved in the profile: accounts.json decides every time.
            if let Ok(a3) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                let _ = a3.SetSavesInProfile(false);
            }
            let _ = args.SetState(if allow {
                COREWEBVIEW2_PERMISSION_STATE_ALLOW
            } else {
                COREWEBVIEW2_PERMISSION_STATE_DENY
            });
        }
    }

    /// Hooks one account page: microphone / camera requests go to `decide(device, origin)`,
    /// `on_audio(playing)` follows sound (a call in progress keeps the account awake).
    /// Runs on the UI thread (inside `Webview::with_webview`).
    pub fn attach(
        core: &ICoreWebView2,
        origins: &[&str],
        decide: impl Fn(Device, &str) -> Decision + 'static,
        on_audio: impl Fn(bool) + 'static,
    ) {
        unsafe {
            // Answers an older version saved through WebView2's own prompt would win over
            // accounts.json: clear them.
            if let Ok(profile) = core
                .cast::<ICoreWebView2_13>()
                .and_then(|c| c.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile4>())
            {
                for origin in origins {
                    for kind in [
                        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                        COREWEBVIEW2_PERMISSION_KIND_CAMERA,
                    ] {
                        let _ = profile.SetPermissionState(
                            kind,
                            &HSTRING::from(*origin),
                            COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
                            &SetPermissionStateCompletedHandler::create(Box::new(|_| Ok(()))),
                        );
                    }
                }
            }

            let mut token = 0i64;
            let _ = core.add_PermissionRequested(
                &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    args.PermissionKind(&mut kind)?;
                    let Some(device) = device_of(kind) else {
                        return Ok(());
                    };
                    let mut uri = PWSTR::null();
                    args.Uri(&mut uri)?;
                    let uri = CoTaskMemPWSTR::from(uri).to_string();
                    match decide(device, &uri) {
                        Decision::Allow => set_state(&args, true),
                        Decision::Deny => set_state(&args, false),
                        Decision::Wait(id) => match args.GetDeferral() {
                            Ok(deferral) => PENDING.with(|p| {
                                p.borrow_mut().push(Pending {
                                    id,
                                    args: args.clone(),
                                    deferral,
                                })
                            }),
                            Err(_) => set_state(&args, false),
                        },
                    }
                    Ok(())
                })),
                &mut token,
            );

            if let Ok(c8) = core.cast::<ICoreWebView2_8>() {
                let mut token = 0i64;
                let _ = c8.add_IsDocumentPlayingAudioChanged(
                    &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(
                        move |sender, _| {
                            if let Some(sender) =
                                sender.and_then(|s| s.cast::<ICoreWebView2_8>().ok())
                            {
                                let mut playing = BOOL::default();
                                sender.IsDocumentPlayingAudio(&mut playing)?;
                                on_audio(playing.as_bool());
                            }
                            Ok(())
                        },
                    )),
                    &mut token,
                );
            }
        }
    }

    /// Finishes a request the prompt answered. UI thread only. Returns false if it is gone
    /// (the page was closed or reloaded meanwhile).
    pub fn answer(id: u64, allow: bool) -> bool {
        let found = PENDING.with(|p| {
            let mut p = p.borrow_mut();
            let i = p.iter().position(|x| x.id == id)?;
            Some(p.remove(i))
        });
        let Some(found) = found else {
            return false;
        };
        set_state(&found.args, allow);
        unsafe {
            let _ = found.deferral.Complete();
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_old_files() {
        let m: Media = serde_json::from_str("{}").unwrap();
        assert_eq!(m, Media::default());
        assert_eq!(m.mic, Access::Ask);
        assert!(!m.screen_blocked());
        let m: Media = serde_json::from_str(r#"{"mic":"allow","screen":"block"}"#).unwrap();
        assert_eq!(m.get(Device::Mic), Access::Allow);
        assert_eq!(m.get(Device::Camera), Access::Ask);
        assert!(m.screen_blocked());
    }
}
