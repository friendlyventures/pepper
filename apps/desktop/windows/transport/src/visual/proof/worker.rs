//! One suspended copy of the current executable, restricted before its first
//! instruction. Register a temporary user profile without changing any ACLs.
use super::Check;
use std::{
    env,
    ffi::OsString,
    fs::OpenOptions,
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
    },
    ptr,
};
use windows::{
    Win32::{
        Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0},
        Security::{
            Isolation::{
                CreateAppContainerProfile, DeleteAppContainerProfile,
                DeriveAppContainerSidFromAppContainerName,
            },
            *,
        },
        System::{JobObjects::*, SystemInformation::GetWindowsDirectoryW, Threading::*},
    },
    core::{PCWSTR, PWSTR, w},
};

pub struct Owned(pub HANDLE);
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

struct Sid(PSID);
const PROFILE: PCWSTR = w!("Pepper.VisualProof");
impl Sid {
    fn new() -> Check<Self> {
        Ok(Self(unsafe {
            DeriveAppContainerSidFromAppContainerName(PROFILE)?
        }))
    }
}
impl Drop for Sid {
    fn drop(&mut self) {
        unsafe {
            FreeSid(self.0);
        }
    }
}

// Deriving a SID does not register a per-user AppContainer. Only a successful
// create grants ownership. In particular, never reuse or delete an existing one.
pub struct Profile(Option<Sid>);

impl Profile {
    pub fn create() -> Check<Self> {
        let sid = unsafe {
            CreateAppContainerProfile(PROFILE, PROFILE, w!("Pepper synthetic video test"), None)
        }
        .map_err(|e| format!("Register test AppContainer: {e}"))?;
        Ok(Self(Some(Sid(sid))))
    }

    pub fn remove(&mut self) -> Check<()> {
        if self.0.take().is_some() {
            for delay in [0, 50, 200, 500] {
                std::thread::sleep(std::time::Duration::from_millis(delay));
                match unsafe { DeleteAppContainerProfile(PROFILE) } {
                    Ok(()) => return Ok(()),
                    Err(e) if delay == 500 => {
                        return Err(format!("Remove test AppContainer: {e}").into());
                    }
                    Err(_) => continue,
                }
            }
        }
        Ok(())
    }
}

impl Drop for Profile {
    fn drop(&mut self) {
        if let Err(error) = self.remove() {
            eprintln!("{error}");
        }
    }
}

pub fn verify(process: HANDLE) -> Check<()> {
    unsafe {
        let mut raw = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut raw)?;
        let token = Owned(raw);
        let mut len = 0;
        let mut flag = 0u32;
        GetTokenInformation(
            token.0,
            TokenIsAppContainer,
            Some(ptr::from_mut(&mut flag).cast()),
            4,
            &mut len,
        )?;
        if flag != 1 {
            return Err("Expected AppContainer".into());
        }
        // TOKEN_APPCONTAINER_INFORMATION is followed by its SID in this buffer.
        let mut buffer = [0usize; 64];
        GetTokenInformation(
            token.0,
            TokenAppContainerSid,
            Some(buffer.as_mut_ptr().cast()),
            size_of_val(&buffer) as u32,
            &mut len,
        )?;
        let info = &*buffer.as_ptr().cast::<TOKEN_APPCONTAINER_INFORMATION>();
        EqualSid(info.TokenAppContainer, Sid::new()?.0)?;
        let mut caps = TOKEN_GROUPS::default();
        GetTokenInformation(
            token.0,
            TokenCapabilities,
            Some(ptr::from_mut(&mut caps).cast()),
            size_of::<TOKEN_GROUPS>() as u32,
            &mut len,
        )?;
        if caps.GroupCount != 0 {
            return Err("Unexpected AppContainer capabilities".into());
        }
    }
    Ok(())
}

struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
impl Drop for Attributes {
    fn drop(&mut self) {
        unsafe {
            DeleteProcThreadAttributeList(self.0);
        }
    }
}

pub struct Worker {
    process: Owned,
    job: Option<Owned>,
}

pub fn exit_reason(status: u32) -> String {
    if status & 0x80000000 != 0 {
        format!("OpenSharedResource1 HRESULT or system exit {status:#010x}")
    } else {
        format!("exit stage {status:#x}")
    }
}

// CreateProcessW needs profile paths to initialize an AppContainer. Build a
// sorted, double-NUL-terminated Unicode block without PATH or CI credentials.
fn worker_environment(root: &[u16]) -> Check<Vec<u16>> {
    let windows = String::from_utf16(root).map_err(|_| "Invalid Windows directory")?;
    let mut block = Vec::new();
    for name in [
        "APPDATA",
        "LOCALAPPDATA",
        "SystemDrive",
        "SystemRoot",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "windir",
    ] {
        let value = match name {
            "SystemDrive" => windows.get(..2).ok_or("Invalid system drive")?.to_owned(),
            "SystemRoot" | "windir" => windows.clone(),
            _ => env::var(name).map_err(|_| format!("Missing worker variable {name}"))?,
        };
        // Accept only local drive paths, with no embedded controls, alternate
        // streams, or unresolved variable references. Never log a value.
        let bytes = value.as_bytes();
        if !matches!(bytes, [b'a'..=b'z' | b'A'..=b'Z', b':', ..])
            || (name != "SystemDrive" && bytes.get(2) != Some(&b'\\'))
            || value[2..].contains([':', '%', '"'])
            || value.chars().any(char::is_control)
        {
            return Err(format!("Invalid worker variable {name}").into());
        }
        block.extend(
            name.encode_utf16()
                .chain([b'=' as u16])
                .chain(value.encode_utf16())
                .chain([0]),
        );
    }
    block.push(0);
    Ok(block)
}

impl Drop for Worker {
    fn drop(&mut self) {
        // Also on verification failure or timeout, kill before waiting so the
        // child releases its profile handles before the profile is deleted.
        drop(self.job.take());
        unsafe {
            WaitForSingleObject(self.process.0, 5000);
        }
    }
}

impl Worker {
    pub fn launch(textures: [HANDLE; 2]) -> Check<Self> {
        let path = env::current_exe()?;
        // Keep the fixed image locked against replacement across CreateProcess.
        let _image = OpenOptions::new().read(true).share_mode(1).open(&path)?;
        let exe = path
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>();
        let mut args = format!(
            "pepper-transport.exe --visual-proof-child {} {}\0",
            textures[0].0 as usize, textures[1].0 as usize
        )
        .encode_utf16()
        .collect::<Vec<_>>();
        let mut root = [0u16; 512];
        let n = unsafe { GetWindowsDirectoryW(Some(&mut root)) } as usize;
        if n == 0 || n >= root.len() {
            return Err("No Windows directory".into());
        }
        let environment = worker_environment(&root[..n])?;
        let sid = Sid::new()?;
        let caps = SECURITY_CAPABILITIES {
            AppContainerSid: sid.0,
            ..Default::default()
        };
        unsafe {
            let job = Owned(CreateJobObjectW(None, None)?);
            let limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
                BasicLimitInformation: JOBOBJECT_BASIC_LIMIT_INFORMATION {
                    LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                        | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                        | JOB_OBJECT_LIMIT_PROCESS_MEMORY,
                    ActiveProcessLimit: 1,
                    ..Default::default()
                },
                ProcessMemoryLimit: 512 * 1024 * 1024,
                ..Default::default()
            };
            SetInformationJobObject(
                job.0,
                JobObjectExtendedLimitInformation,
                ptr::from_ref(&limits).cast(),
                size_of_val(&limits) as u32,
            )?;

            let mut bytes = 0;
            let _ = InitializeProcThreadAttributeList(None, 3, None, &mut bytes);
            if !(1..=65536).contains(&bytes) {
                return Err("Invalid attribute size".into());
            }
            let mut storage = vec![0usize; bytes.div_ceil(size_of::<usize>())];
            let list = LPPROC_THREAD_ATTRIBUTE_LIST(storage.as_mut_ptr().cast());
            InitializeProcThreadAttributeList(Some(list), 3, None, &mut bytes)?;
            // Backing memory, capability SID, job and handle array live through launch.
            let guard = Attributes(list);
            for (key, value, size) in [
                (
                    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                    ptr::from_ref(&caps).cast(),
                    size_of_val(&caps),
                ),
                (
                    PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                    textures.as_ptr().cast(),
                    size_of_val(&textures),
                ),
                (
                    PROC_THREAD_ATTRIBUTE_JOB_LIST,
                    ptr::from_ref(&job.0).cast(),
                    size_of::<HANDLE>(),
                ),
            ] {
                UpdateProcThreadAttribute(list, 0, key as usize, Some(value), size, None, None)?;
            }
            let start = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: size_of::<STARTUPINFOEXW>() as u32,
                    ..Default::default()
                },
                lpAttributeList: list,
            };
            let mut info = PROCESS_INFORMATION::default();
            CreateProcessW(
                PCWSTR(exe.as_ptr()),
                Some(PWSTR(args.as_mut_ptr())),
                None,
                None,
                true,
                EXTENDED_STARTUPINFO_PRESENT
                    | CREATE_NO_WINDOW
                    | CREATE_SUSPENDED
                    | CREATE_UNICODE_ENVIRONMENT,
                Some(environment.as_ptr().cast()),
                PCWSTR(root.as_ptr()),
                ptr::from_ref(&start).cast(),
                &mut info,
            )
            .map_err(|e| format!("Launch AppContainer worker: {e}"))?;
            drop(guard);
            let child = Self {
                process: Owned(info.hProcess),
                job: Some(job),
            };
            let thread = Owned(info.hThread);
            verify(child.process.0).map_err(|e| format!("Verify suspended worker token: {e}"))?;
            let mut image = vec![0u16; 32768];
            let mut len = image.len() as u32;
            QueryFullProcessImageNameW(
                child.process.0,
                PROCESS_NAME_FORMAT(0),
                PWSTR(image.as_mut_ptr()),
                &mut len,
            )?;
            let actual = std::path::PathBuf::from(OsString::from_wide(&image[..len as usize]));
            if path.canonicalize()? != actual.canonicalize()? {
                return Err("Unexpected worker image".into());
            }
            if ResumeThread(thread.0) != 1 {
                return Err("Worker resume failed".into());
            }
            Ok(child)
        }
    }

    pub fn finish(self) -> Check<()> {
        unsafe {
            if WaitForSingleObject(self.process.0, 5000) != WAIT_OBJECT_0 {
                return Err("Worker exit timed out".into());
            }
            let mut status = 0;
            GetExitCodeProcess(self.process.0, &mut status)?;
            if status != 0 {
                return Err(format!("Worker {}", exit_reason(status)).into());
            }
        }
        Ok(())
    }
}
