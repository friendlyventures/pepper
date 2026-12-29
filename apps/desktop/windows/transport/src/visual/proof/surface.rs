//! Private WARP target + two producer slots. Readback is only for this
//! synthetic test's own texture. No window, desktop or swap chain.
use super::{Check, HEIGHT, WIDTH, worker::Owned};
use windows::{
    Win32::{
        Foundation::{
            GetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT, HMODULE, S_OK, WAIT_TIMEOUT,
        },
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_WARP,
            Direct3D11::*,
            Dxgi::{
                Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC},
                *,
            },
        },
        Security::SECURITY_ATTRIBUTES,
    },
    core::Interface,
};

pub struct Warp(ID3D11Device, ID3D11DeviceContext);

fn desc() -> D3D11_TEXTURE2D_DESC {
    D3D11_TEXTURE2D_DESC {
        Width: WIDTH,
        Height: HEIGHT,
        ArraySize: 1,
        MipLevels: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        ..Default::default()
    }
}

impl Warp {
    pub fn new() -> Check<Self> {
        let (mut device, mut context) = (None, None);
        unsafe {
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_WARP,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
        }
        Ok(Self(
            device.ok_or("Missing device")?,
            context.ok_or("Missing context")?,
        ))
    }

    fn texture(&self, desc: D3D11_TEXTURE2D_DESC) -> Check<ID3D11Texture2D> {
        let mut texture = None;
        unsafe {
            self.0.CreateTexture2D(&desc, None, Some(&mut texture))?;
        }
        Ok(texture.ok_or("Missing texture")?)
    }

    pub fn control_slot(&self) -> Check<(Slot, Owned)> {
        self.slot(DXGI_SHARED_RESOURCE_WRITE.0)
    }

    // Only the two blank synthetic worker textures get read/write handles.
    pub fn worker_slot(&self) -> Check<(Slot, Owned)> {
        self.slot(DXGI_SHARED_RESOURCE_READ.0 | DXGI_SHARED_RESOURCE_WRITE.0)
    }

    fn slot(&self, access: u32) -> Check<(Slot, Owned)> {
        let texture = self.texture(D3D11_TEXTURE2D_DESC {
            BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
            MiscFlags: (D3D11_RESOURCE_MISC_SHARED_NTHANDLE.0
                | D3D11_RESOURCE_MISC_SHARED_KEYEDMUTEX.0) as u32,
            ..desc()
        })?;
        let attr = SECURITY_ATTRIBUTES {
            nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
            bInheritHandle: true.into(),
            ..Default::default()
        };
        let handle = Owned(unsafe {
            texture
                .cast::<IDXGIResource1>()?
                .CreateSharedHandle(Some(&attr), access, None)?
        });
        let mut flags = 0;
        unsafe {
            GetHandleInformation(handle.0, &mut flags)?;
        }
        if flags & HANDLE_FLAG_INHERIT.0 == 0 {
            return Err("Graphics slot is not inheritable".into());
        }
        Ok((Slot(texture.cast()?, texture), handle))
    }

    pub fn open(&self, handle: HANDLE) -> Result<Slot, i32> {
        let device = self.0.cast::<ID3D11Device1>().map_err(|_| 20)?;
        let dxgi = self.0.cast::<IDXGIDevice>().map_err(|_| 21)?;
        let adapter = unsafe { dxgi.GetAdapter() }.map_err(|_| 22)?;
        let factory: IDXGIFactory2 = unsafe { adapter.GetParent() }.map_err(|_| 23)?;
        let luid = unsafe { adapter.GetDesc() }.map_err(|_| 24)?.AdapterLuid;
        // A known different adapter cannot import this slot. If querying the
        // resource is unavailable, OpenSharedResource1 is authoritative.
        if unsafe { factory.GetSharedResourceAdapterLuid(handle) }.is_ok_and(|id| id != luid) {
            return Err(25);
        }
        // Preserve the full HRESULT on the dedicated child exit channel.
        let texture: ID3D11Texture2D =
            unsafe { device.OpenSharedResource1(handle) }.map_err(|e| e.code().0)?;
        let mut actual = D3D11_TEXTURE2D_DESC::default();
        unsafe {
            texture.GetDesc(&mut actual);
        }
        if actual.Width != WIDTH
            || actual.Height != HEIGHT
            || actual.Format != desc().Format
            || actual.SampleDesc.Count != 1
            || actual.MipLevels != 1
            || actual.ArraySize != 1
        {
            return Err(26);
        }
        Ok(Slot(texture.cast().map_err(|_| 27)?, texture))
    }

    fn upload(&self, dest: &ID3D11Texture2D, pixels: &[u8]) -> Check<()> {
        if pixels.len() != (WIDTH * HEIGHT * 4) as usize {
            return Err("Unexpected BGRA length".into());
        }
        unsafe {
            self.1
                .UpdateSubresource(dest, 0, None, pixels.as_ptr().cast(), WIDTH * 4, 0);
            self.1.Flush();
            self.0.GetDeviceRemovedReason()?;
        }
        Ok(())
    }
}

pub struct Slot(IDXGIKeyedMutex, ID3D11Texture2D);

impl Slot {
    pub fn acquire(&self, key: u64, ms: u32) -> Check<bool> {
        // windows-rs .AcquireSync() erases positive WAIT_TIMEOUT / WAIT_ABANDONED.
        let result = unsafe { (self.0.vtable().AcquireSync)(self.0.as_raw(), key, ms) };
        if result == S_OK {
            Ok(true)
        } else if result.0 == WAIT_TIMEOUT.0 as i32 {
            Ok(false)
        } else {
            Err(format!("Unusable keyed mutex {result:?}").into())
        }
    }

    pub fn release(&self, key: u64) -> Check<()> {
        unsafe {
            self.0.ReleaseSync(key)?;
        }
        Ok(())
    }

    pub fn publish(&self, gpu: &Warp, key: u64, pixels: &[u8]) -> Check<()> {
        if !self.acquire(key, 5000)? {
            return Err("Missing producer slot".into());
        }
        gpu.upload(&self.1, pixels)?;
        self.release(1)
    }
}

pub struct Target<'a> {
    gpu: &'a Warp,
    private: ID3D11Texture2D,
    staging: ID3D11Texture2D,
    epoch: Option<u64>,
}

impl<'a> Target<'a> {
    pub fn new(gpu: &'a Warp, epoch: u64) -> Check<Self> {
        let staging = gpu.texture(D3D11_TEXTURE2D_DESC {
            Usage: D3D11_USAGE_STAGING,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            ..desc()
        })?;
        let target = Self {
            gpu,
            private: gpu.texture(desc())?,
            staging,
            epoch: Some(epoch),
        };
        target.clear()?;
        Ok(target)
    }

    fn clear(&self) -> Check<()> {
        self.gpu.upload(
            &self.private,
            &[0, 0, 0, 255].repeat((WIDTH * HEIGHT) as usize),
        )
    }

    pub fn revoke(&mut self) -> Check<()> {
        self.epoch = None;
        self.clear()
    }

    pub fn present(&self, slot: &Slot, epoch: u64) -> Check<bool> {
        // The long wait here bounds test startup including process creation.
        // A live presenter would only poll and skip a busy slot.
        if !slot.acquire(1, 10000)? {
            return Err("No published picture".into());
        }
        let accept = self.epoch == Some(epoch);
        if accept {
            unsafe {
                self.gpu.1.CopyResource(&self.private, &slot.1);
                self.gpu.1.Flush();
            }
        }
        slot.release(0)?;
        Ok(accept)
    }

    pub fn expect_red(&self, red: bool) -> Check<()> {
        let mut map = D3D11_MAPPED_SUBRESOURCE::default();
        unsafe {
            self.gpu.1.CopyResource(&self.staging, &self.private);
            self.gpu
                .1
                .Map(&self.staging, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let ok = !map.pData.is_null()
                && map.RowPitch >= WIDTH * 4
                && (0..HEIGHT).all(|y| {
                    let row = map
                        .pData
                        .cast::<u8>()
                        .add(y as usize * map.RowPitch as usize);
                    std::slice::from_raw_parts(row, WIDTH as usize * 4)
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .all(|&[b, g, r, a]| {
                            a == 255
                                && if red {
                                    r >= 245 && g < 10 && b < 10
                                } else {
                                    [b, g, r] == [0; 3]
                                }
                        })
                });
            self.gpu.1.Unmap(&self.staging, 0);
            if !ok {
                return Err("Offscreen pixel mismatch".into());
            }
        }
        Ok(())
    }
}
