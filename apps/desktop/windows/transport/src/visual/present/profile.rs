//! The call broker can be terminated abruptly, even during startup. This
//! separate custodian creates exactly one profile and deletes only its own
//! on pipe EOF. It never accepts a profile name, path, or command from IPC.
use super::Check;
use std::{
    io::{Read, Write, stdin, stdout},
    os::windows::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Security::{
            FreeSid,
            Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile},
        },
        System::Threading::CREATE_NO_WINDOW,
    },
    core::{GUID, HSTRING, w},
};

pub(super) fn name(nonce: &str) -> Check<String> {
    if nonce.len() != 32 || !nonce.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid profile nonce".into());
    }
    Ok(format!("Pepper.CallPresenter.{nonce}"))
}

fn hold() -> Check<()> {
    let nonce = format!("{:032x}", GUID::new()?.to_u128());
    let name = HSTRING::from(name(&nonce)?);
    // An existing profile is always a failure. No open-on-collision branch,
    // no capability SID list and no changes to executable or directory ACLs.
    unsafe {
        let sid = CreateAppContainerProfile(&name, w!("Pepper"), w!("Call presenter"), None)?;
        FreeSid(sid);
    }
    let sent = stdout()
        .write_all(nonce.as_bytes())
        .and_then(|_| stdout().flush());
    if sent.is_ok() {
        let _ = stdin().read(&mut [0u8]);
    }
    // If the broker died, Windows may still be closing its kill-on-close job.
    for _ in 0..20 {
        if unsafe { DeleteAppContainerProfile(&name) }.is_ok() {
            sent?;
            return Ok(());
        }
        thread::sleep(Duration::from_millis(50));
    }
    Err("Profile cleanup failed".into())
}

pub fn serve() -> ! {
    std::process::exit(if hold().is_ok() { 0 } else { 1 })
}

pub(super) struct Lease {
    pub nonce: String,
    child: Child,
}

impl Lease {
    pub fn open(path: &Path) -> Check<Self> {
        let mut child = Command::new(path)
            .arg("--visual-profile")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW.0)
            .spawn()?;
        let mut bytes = [0; 32];
        child
            .stdout
            .take()
            .ok_or("Profile pipe")?
            .read_exact(&mut bytes)?;
        let nonce = String::from_utf8(bytes.to_vec())?;
        name(&nonce)?;
        Ok(Self { nonce, child })
    }

    pub fn close(&mut self) -> Check<()> {
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if let Some(exit) = self.child.try_wait()? {
                return if exit.success() {
                    Ok(())
                } else {
                    Err("Profile cleanup failed".into())
                };
            }
            thread::sleep(Duration::from_millis(10));
        }
        Err("Profile cleanup timeout".into())
    }
}
