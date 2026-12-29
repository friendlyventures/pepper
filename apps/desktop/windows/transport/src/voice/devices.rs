//! Only Windows supplies device IDs. The shell receives short display names
//! and selects a row from one snapshot. The renderer receives only a kind.
use super::wasapi::Apartment;
use std::{
    sync::mpsc::{Receiver, sync_channel},
    thread,
    time::Duration,
};
use windows::{
    Win32::{
        Devices::FunctionDiscovery::{
            PKEY_Device_EnumeratorName, PKEY_Device_FriendlyName, PKEY_Device_Parent,
        },
        Foundation::{E_FAIL, PROPERTYKEY},
        Media::Audio::*,
        System::Com::{
            CLSCTX_ALL, CoCreateInstance, CoTaskMemFree, STGM_READ,
            StructuredStorage::PropVariantToUInt32,
        },
    },
    core::{PCWSTR, Result},
};

pub fn enumerator() -> Result<IMMDeviceEnumerator> {
    unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
}

pub fn default(devices: &IMMDeviceEnumerator, flow: EDataFlow) -> Result<IMMDevice> {
    unsafe {
        devices
            .GetDefaultAudioEndpoint(flow, eCommunications)
            .or_else(|_| devices.GetDefaultAudioEndpoint(flow, eConsole))
    }
}

pub fn ready() -> Result<()> {
    let _com = Apartment::enter()?;
    let devices = enumerator()?;
    for flow in [eCapture, eRender] {
        let endpoint = default(&devices, flow)?;
        if unsafe { endpoint.GetState()? } != DEVICE_STATE_ACTIVE {
            return Err(E_FAIL.into());
        }
    }
    Ok(())
}

pub fn id(device: &IMMDevice) -> Result<String> {
    unsafe {
        let p = device.GetId()?;
        let id = p.to_string();
        CoTaskMemFree(Some(p.0.cast()));
        Ok(id?)
    }
}

pub fn active(devices: &IMMDeviceEnumerator, id: &str) -> Result<IMMDevice> {
    let wide: Vec<_> = id.encode_utf16().chain([0]).collect();
    unsafe {
        let device = devices.GetDevice(PCWSTR(wide.as_ptr()))?;
        if device.GetState()? != DEVICE_STATE_ACTIVE {
            return Err(E_FAIL.into());
        }
        Ok(device)
    }
}

pub struct Output {
    pub id: String,
    pub kind: &'static str,
    pub name: String,
}

fn describe(endpoint: &IMMDevice) -> Result<Output> {
    unsafe {
        let props = endpoint.OpenPropertyStore(STGM_READ)?;
        let text = |key: &PROPERTYKEY| {
            props
                .GetValue(key)
                .map(|v| v.to_string())
                .unwrap_or_default()
        };
        let name: String = text(&PKEY_Device_FriendlyName)
            .chars()
            .filter(|c| !c.is_control())
            .take(60)
            .collect();
        let wireless = [text(&PKEY_Device_Parent), text(&PKEY_Device_EnumeratorName)]
            .iter()
            .any(|s| s.to_ascii_uppercase().starts_with("BTH"))
            || name.to_ascii_lowercase().contains("bluetooth");
        let form = props
            .GetValue(&PKEY_AudioEndpoint_FormFactor)
            .and_then(|v| PropVariantToUInt32(&v))
            .ok();
        let kind = match form.map(|n| EndpointFormFactor(n as i32)) {
            _ if wireless => "bluetooth",
            Some(f) if f == Speakers => "speaker",
            Some(f) if f == Headset || f == Headphones => "wired",
            Some(f) if f == Handset => "receiver",
            _ => "other",
        };
        Ok(Output {
            id: id(endpoint)?,
            kind,
            name: if name.trim().is_empty() {
                "Audio output".to_owned()
            } else {
                name
            },
        })
    }
}

pub struct Snapshot {
    pub audible: bool,
    pub input: String,
    pub output: String,
    pub outputs: Vec<Output>,
}

fn enumerate(devices: &IMMDeviceEnumerator) -> Result<Snapshot> {
    let input = id(&default(devices, eCapture)?)?;
    let output = id(&default(devices, eRender)?)?;
    let mut outputs = Vec::new();
    unsafe {
        let list = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        for i in 0..list.GetCount()?.min(16) {
            if let Ok(item) = list.Item(i).and_then(|d| describe(&d)) {
                outputs.push(item);
            }
        }
    }
    Ok(Snapshot {
        audible: super::tones::permitted(),
        input,
        output,
        outputs,
    })
}

// Keep slow driver and property queries out of the audio callbacks. The
// helper lives for a single call. No device preference survives hangup.
pub fn watch() -> Receiver<Snapshot> {
    let (tx, rx) = sync_channel(1);
    let _ = thread::Builder::new()
        .name("audio-devices".into())
        .spawn(move || {
            let Ok(_com) = Apartment::enter() else { return };
            let Ok(devices) = enumerator() else { return };
            loop {
                if let Ok(snapshot) = enumerate(&devices)
                    && tx.send(snapshot).is_err()
                {
                    break;
                }
                thread::sleep(Duration::from_secs(1));
            }
        });
    rx
}
