//! Windows dictation helpers: focused UI role detection, reliable SendInput pasting,
//! and low-level modifier hook watching.

use crate::win;
use serde_json::{json, Value};
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use windows::Win32::Foundation::{HINSTANCE, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, UIA_ButtonControlTypeId, UIA_CheckBoxControlTypeId,
    UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_HyperlinkControlTypeId,
    UIA_MenuBarControlTypeId, UIA_MenuControlTypeId, UIA_MenuItemControlTypeId,
    UIA_RadioButtonControlTypeId, UIA_SplitButtonControlTypeId, UIA_TabItemControlTypeId,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
    VIRTUAL_KEY, VK_CONTROL, VK_INSERT, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_MENU, VK_RCONTROL,
    VK_RMENU, VK_RSHIFT, VK_SHIFT, VK_V,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetForegroundWindow, GetMessageW, GetWindowTextW,
    GetWindowThreadProcessId, SetWindowsHookExW, TranslateMessage, UnhookWindowsHookEx, HHOOK,
    KBDLLHOOKSTRUCT, MSG, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
};

fn control_type_role(id: i32) -> &'static str {
    if id == UIA_ButtonControlTypeId.0 {
        "button"
    } else if id == UIA_MenuItemControlTypeId.0 {
        "menuitem"
    } else if id == UIA_MenuControlTypeId.0 {
        "menu"
    } else if id == UIA_MenuBarControlTypeId.0 {
        "menubar"
    } else if id == UIA_CheckBoxControlTypeId.0 {
        "checkbox"
    } else if id == UIA_RadioButtonControlTypeId.0 {
        "radiobutton"
    } else if id == UIA_TabItemControlTypeId.0 {
        "tabitem"
    } else if id == UIA_SplitButtonControlTypeId.0 {
        "splitbutton"
    } else if id == UIA_HyperlinkControlTypeId.0 {
        "link"
    } else if id == UIA_EditControlTypeId.0 {
        "edit"
    } else if id == UIA_DocumentControlTypeId.0 {
        "document"
    } else {
        ""
    }
}

pub fn focus() -> Value {
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.0.is_null() {
            return json!({ "bundleId": "", "app": "", "role": "" });
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        let procs = win::processes();
        let exe = procs.get(&pid).map(|p| p.exe.clone()).unwrap_or_default();

        let mut buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, &mut buf);
        let title = if len > 0 {
            String::from_utf16_lossy(&buf[..len as usize])
        } else {
            String::new()
        };

        let mut role = String::new();
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        if let Ok(uia) = CoCreateInstance::<_, IUIAutomation>(&CUIAutomation, None, CLSCTX_ALL) {
            if let Ok(el) = uia.GetFocusedElement() {
                if let Ok(ct) = el.CurrentControlType() {
                    role = control_type_role(ct.0).to_string();
                }
            }
        }

        json!({ "bundleId": exe, "app": title, "role": role })
    }
}

fn key_event(vk: VIRTUAL_KEY, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: if up { KEYEVENTF_KEYUP } else { Default::default() },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

pub fn paste(args: &[String]) -> Value {
    let shift = args.iter().any(|a| a == "--shift");
    let shift_insert = args.iter().any(|a| a == "--shift-insert");

    unsafe {
        // Release any still-held modifiers (e.g. RightShift/Alt/Ctrl from the dictation hotkey)
        // so Windows sees a clean paste chord.
        let mut seq: Vec<INPUT> = Vec::new();
        for vk in [VK_SHIFT, VK_LSHIFT, VK_RSHIFT, VK_CONTROL, VK_LCONTROL, VK_RCONTROL, VK_MENU, VK_LMENU, VK_RMENU] {
            if (GetAsyncKeyState(vk.0 as i32) as u16 & 0x8000) != 0 {
                seq.push(key_event(vk, true));
            }
        }
        if !seq.is_empty() {
            SendInput(&seq, std::mem::size_of::<INPUT>() as i32);
            std::thread::sleep(std::time::Duration::from_millis(20));
            seq.clear();
        }

        if shift_insert {
            seq.push(key_event(VK_SHIFT, false));
            seq.push(key_event(VK_INSERT, false));
            seq.push(key_event(VK_INSERT, true));
            seq.push(key_event(VK_SHIFT, true));
        } else if shift {
            seq.push(key_event(VK_CONTROL, false));
            seq.push(key_event(VK_SHIFT, false));
            seq.push(key_event(VK_V, false));
            seq.push(key_event(VK_V, true));
            seq.push(key_event(VK_SHIFT, true));
            seq.push(key_event(VK_CONTROL, true));
        } else {
            seq.push(key_event(VK_CONTROL, false));
            seq.push(key_event(VK_V, false));
            seq.push(key_event(VK_V, true));
            seq.push(key_event(VK_CONTROL, true));
        }

        let sent = SendInput(&seq, std::mem::size_of::<INPUT>() as i32);
        json!({ "ok": sent == seq.len() as u32 })
    }
}

static TARGET_VK: AtomicU32 = AtomicU32::new(VK_RSHIFT.0 as u32);
static KEY_PRESSED: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn ll_keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 {
        let kb = *(lparam.0 as *const KBDLLHOOKSTRUCT);
        let target = TARGET_VK.load(Ordering::Relaxed);
        if kb.vkCode == target {
            let msg = wparam.0 as u32;
            let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
            let up = msg == WM_KEYUP || msg == WM_SYSKEYUP;
            if down && !KEY_PRESSED.swap(true, Ordering::SeqCst) {
                println!("{{\"t\":\"down\"}}");
            } else if up && KEY_PRESSED.swap(false, Ordering::SeqCst) {
                println!("{{\"t\":\"up\"}}");
            }
        }
    }
    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

pub fn watch_key(name: &str) -> ! {
    let vk = match name {
        "RightShift" => VK_RSHIFT.0 as u32,
        "RightAlt" | "RightOption" => VK_RMENU.0 as u32,
        "RightControl" => VK_RCONTROL.0 as u32,
        _ => VK_RSHIFT.0 as u32,
    };
    TARGET_VK.store(vk, Ordering::Relaxed);
    KEY_PRESSED.store(false, Ordering::SeqCst);

    std::thread::spawn(|| {
        let mut buf = [0u8; 64];
        let mut stdin = std::io::stdin().lock();
        while let Ok(n) = stdin.read(&mut buf) {
            if n == 0 {
                break;
            }
        }
        std::process::exit(0);
    });

    unsafe {
        let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(ll_keyboard_proc), HINSTANCE::default(), 0);
        if let Ok(h) = hook {
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let _ = UnhookWindowsHookEx(h);
        }
    }
    std::process::exit(0)
}
