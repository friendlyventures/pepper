//! One suspended copy of the current executable, restricted before its first
//! instruction. Each launch leases a new zero-capability profile.
use super::Check;
use std::{
    env,
    ffi::OsString,
    fs::OpenOptions,
    mem::size_of,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        fs::OpenOptionsExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    ptr,
};
use windows::{
    Win32::{
        Foundation::{
            CloseHandle, DUPLICATE_HANDLE_OPTIONS, DuplicateHandle, HANDLE, HANDLE_FLAG_INHERIT,
            SetHandleInformation, WAIT_OBJECT_0, WAIT_TIMEOUT,
        },
        Security::{Isolation::DeriveAppContainerSidFromAppContainerName, *},
        System::{
            JobObjects::*, Pipes::CreatePipe, SystemInformation::GetWindowsDirectoryW, Threading::*,
        },
    },
    core::{HSTRING, PCWSTR, PWSTR},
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
impl Drop for Sid {
    fn drop(&mut self) {
        unsafe {
            FreeSid(self.0);
        }
    }
}

pub fn verify(process: HANDLE, nonce: &str) -> Check<()> {
    let name = super::profile::name(nonce)?;
    let sid = Sid(unsafe { DeriveAppContainerSidFromAppContainerName(&HSTRING::from(name))? });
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
        EqualSid(info.TokenAppContainer, sid.0)?;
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
    process: OwnedHandle,
    job: Option<OwnedHandle>,
    lease: super::profile::Lease,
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
        // Closing the job terminates the worker even on a failed startup.
        // Keep the wait bounded. Provisioning owns the profile lifecycle.
        drop(self.job.take());
        unsafe {
            WaitForSingleObject(HANDLE(self.process.as_raw_handle()), 500);
        }
    }
}

impl Worker {
    pub fn finish(mut self) -> Check<()> {
        drop(self.job.take());
        if unsafe { WaitForSingleObject(HANDLE(self.process.as_raw_handle()), 1000) }
            != WAIT_OBJECT_0
        {
            return Err("Presenter did not exit".into());
        }
        self.lease.close()
    }

    pub fn exit_code(&self) -> Option<u32> {
        let mut code = 0;
        unsafe {
            GetExitCodeProcess(HANDLE(self.process.as_raw_handle()), &mut code).ok()?;
        }
        Some(code)
    }
    pub fn running(&self) -> bool {
        unsafe { WaitForSingleObject(HANDLE(self.process.as_raw_handle()), 0) == WAIT_TIMEOUT }
    }

    pub fn connect() -> Check<(Self, std::fs::File, OwnedHandle)> {
        unsafe {
            let mut read = HANDLE::default();
            let mut write = HANDLE::default();
            CreatePipe(&mut read, &mut write, None, 65536)?;
            let read = Owned(read);
            let write = std::fs::File::from_raw_handle(write.0);
            SetHandleInformation(read.0, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT)?;
            let event = OwnedHandle::from_raw_handle(CreateEventW(None, false, false, None)?.0);
            let mut signal = HANDLE::default();
            DuplicateHandle(
                GetCurrentProcess(),
                HANDLE(event.as_raw_handle()),
                GetCurrentProcess(),
                &mut signal,
                EVENT_MODIFY_STATE.0,
                true,
                DUPLICATE_HANDLE_OPTIONS(0),
            )?;
            let signal = Owned(signal);
            let child = Self::launch([read.0, signal.0])?;
            Ok((child, write, event))
        }
    }

    fn launch(handles: [HANDLE; 2]) -> Check<Self> {
        let path = env::current_exe()?;
        // Keep the fixed image locked against replacement across CreateProcess.
        let _image = OpenOptions::new().read(true).share_mode(1).open(&path)?;
        let exe = path
            .as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>();
        let lease = super::profile::Lease::open(&path).map_err(|_| "temporary profile")?;
        let mut args = format!(
            "pepper-transport.exe --visual-present-worker {} {} {}\0",
            lease.nonce, handles[0].0 as usize, handles[1].0 as usize
        )
        .encode_utf16()
        .collect::<Vec<_>>();
        let mut root = [0u16; 512];
        let n = unsafe { GetWindowsDirectoryW(Some(&mut root)) } as usize;
        if n == 0 || n >= root.len() {
            return Err("No Windows directory".into());
        }
        let environment = worker_environment(&root[..n])?;
        let name = super::profile::name(&lease.nonce)?;
        let sid = Sid(unsafe { DeriveAppContainerSidFromAppContainerName(&HSTRING::from(name))? });
        let caps = SECURITY_CAPABILITIES {
            AppContainerSid: sid.0,
            ..Default::default()
        };
        unsafe {
            let raw_job = CreateJobObjectW(None, None)?;
            let job = OwnedHandle::from_raw_handle(raw_job.0);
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
                raw_job,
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
                    handles.as_ptr().cast(),
                    size_of_val(&handles),
                ),
                (
                    PROC_THREAD_ATTRIBUTE_JOB_LIST,
                    ptr::from_ref(&raw_job).cast(),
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
                process: OwnedHandle::from_raw_handle(info.hProcess.0),
                job: Some(job),
                lease,
            };
            let thread = Owned(info.hThread);
            verify(info.hProcess, &child.lease.nonce)
                .map_err(|e| format!("Verify suspended worker token: {e}"))?;
            let mut image = vec![0u16; 32768];
            let mut len = image.len() as u32;
            QueryFullProcessImageNameW(
                info.hProcess,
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
}

pub fn acknowledged(event: &OwnedHandle, ms: u32) -> bool {
    unsafe { WaitForSingleObject(HANDLE(event.as_raw_handle()), ms) == WAIT_OBJECT_0 }
}
