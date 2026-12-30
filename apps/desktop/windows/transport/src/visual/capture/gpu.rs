//! Scale and convert BGRA on the GPU before readback. Only a bounded, even
//! NV12 frame leaves the GPU. Resources are reused until the window resizes.
use super::*;
use std::mem::ManuallyDrop;
use windows::{
    Graphics::DirectX::Direct3D11::{IDirect3DDevice, IDirect3DSurface},
    Win32::{
        Foundation::HMODULE,
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::*,
            Dxgi::{Common::*, IDXGIDevice},
        },
        System::WinRT::Direct3D11::{
            CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
        },
    },
};

pub(super) struct Device {
    pub(super) winrt: IDirect3DDevice,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    video: ID3D11VideoDevice,
    convert: ID3D11VideoContext,
}

impl Device {
    pub(super) fn open() -> Result<Self> {
        unsafe {
            let (mut device, mut context) = (None, None);
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )?;
            let device = device.ok_or(E_FAIL)?;
            let context = context.ok_or(E_FAIL)?;
            let _ = context
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            let dxgi: IDXGIDevice = device.cast()?;
            let winrt = CreateDirect3D11DeviceFromDXGIDevice(&dxgi)?.cast()?;
            Ok(Self {
                winrt,
                video: device.cast()?,
                convert: context.cast()?,
                device,
                context,
            })
        }
    }

    pub(super) fn check(&self) -> Result<()> {
        unsafe { self.device.GetDeviceRemovedReason() }
    }

    fn texture(&self, desc: &D3D11_TEXTURE2D_DESC) -> Result<ID3D11Texture2D> {
        let mut result = None;
        unsafe {
            self.device.CreateTexture2D(desc, None, Some(&mut result))?;
        }
        result.ok_or_else(|| E_FAIL.into())
    }
}

pub(super) struct Converter<'a> {
    gpu: &'a Device,
    input: Size,
    pub(super) size: Size,

    processor: ID3D11VideoProcessor,
    source: ID3D11Texture2D,
    input_view: ID3D11VideoProcessorInputView,
    output: ID3D11Texture2D,
    view: ID3D11VideoProcessorOutputView,
    staging: ID3D11Texture2D,
    pixels: Vec<u8>,
}

impl<'a> Converter<'a> {
    pub(super) fn new(gpu: &'a Device, input: Size) -> Result<Self> {
        let size = pixels::screen_size(input.width, input.height).ok_or(E_INVALIDARG)?;
        let rate = DXGI_RATIONAL {
            Numerator: 30,
            Denominator: 1,
        };
        let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
            InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            InputFrameRate: rate,
            InputWidth: input.width,
            InputHeight: input.height,
            OutputFrameRate: rate,
            OutputWidth: size.width,
            OutputHeight: size.height,
            Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
        };
        unsafe {
            let formats = gpu.video.CreateVideoProcessorEnumerator(&desc)?;
            require(
                formats.CheckVideoProcessorFormat(DXGI_FORMAT_B8G8R8A8_UNORM)?
                    & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_INPUT.0 as u32
                    != 0
                    && formats.CheckVideoProcessorFormat(DXGI_FORMAT_NV12)?
                        & D3D11_VIDEO_PROCESSOR_FORMAT_SUPPORT_OUTPUT.0 as u32
                        != 0,
            )?;
            let processor = gpu.video.CreateVideoProcessor(&formats, 0)?;
            gpu.convert.VideoProcessorSetStreamFrameFormat(
                &processor,
                0,
                D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
            );
            gpu.convert
                .VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            let out = D3D11_TEXTURE2D_DESC {
                Width: size.width,
                Height: size.height,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_NV12,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_RENDER_TARGET.0 as u32,
                ..Default::default()
            };
            // WGC may supply a shader-resource-only texture. Its flags
            // need not permit a processor input view. Copy entirely on GPU.
            let source = gpu.texture(&D3D11_TEXTURE2D_DESC {
                Width: input.width,
                Height: input.height,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                BindFlags: 0,
                ..out
            })?;
            let mut input_view = None;
            gpu.video.CreateVideoProcessorInputView(
                &source,
                &formats,
                &D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                    ..Default::default()
                },
                Some(&mut input_view),
            )?;
            let input_view = input_view.ok_or(E_FAIL)?;
            let output = gpu.texture(&out)?;
            let staging = gpu.texture(&D3D11_TEXTURE2D_DESC {
                Usage: D3D11_USAGE_STAGING,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                BindFlags: 0,
                ..out
            })?;
            let mut view = None;
            gpu.video.CreateVideoProcessorOutputView(
                &output,
                &formats,
                &D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                    ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                    ..Default::default()
                },
                Some(&mut view),
            )?;
            Ok(Self {
                gpu,
                input,
                size,
                source,
                input_view,
                processor,
                view: view.ok_or(E_FAIL)?,
                output,
                staging,
                pixels: Vec::with_capacity(size.nv12()),
            })
        }
    }

    // The CPU copy outlives the pool frame, only until the next read or resize.
    pub(super) fn latest(&self) -> &[u8] {
        &self.pixels
    }

    pub(super) fn read(&mut self, surface: &IDirect3DSurface) -> Result<&[u8]> {
        unsafe {
            let texture: ID3D11Texture2D = surface
                .cast::<IDirect3DDxgiInterfaceAccess>()?
                .GetInterface()?;
            let mut desc = D3D11_TEXTURE2D_DESC::default();
            texture.GetDesc(&mut desc);
            require(
                desc.Width == self.input.width
                    && desc.Height == self.input.height
                    && desc.Format == DXGI_FORMAT_B8G8R8A8_UNORM
                    && desc.ArraySize == 1
                    && desc.MipLevels == 1
                    && desc.SampleDesc.Count == 1,
            )?;
            self.gpu.context.CopyResource(&self.source, &texture);
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: true.into(),
                pInputSurface: ManuallyDrop::new(Some(self.input_view.clone())),
                ..Default::default()
            };
            let result = self.gpu.convert.VideoProcessorBlt(
                &self.processor,
                &self.view,
                0,
                std::slice::from_ref(&stream),
            );
            ManuallyDrop::drop(&mut stream.pInputSurface);
            result?;
            let ctx = &self.gpu.context;
            ctx.CopyResource(&self.staging, &self.output);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            ctx.Map(&self.staging, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let pitch = map.RowPitch as usize;
            // D3D11 NV12 storage is height luma rows plus height/2 chroma
            // rows, both with RowPitch bytes. Never use it after Unmap.
            let ok = !map.pData.is_null()
                && (self.size.width as usize..=32768).contains(&pitch)
                && pixels::pack(
                    std::slice::from_raw_parts(
                        map.pData.cast(),
                        pitch * self.size.height as usize * 3 / 2,
                    ),
                    pitch,
                    self.size,
                    &mut self.pixels,
                )
                .is_some();
            ctx.Unmap(&self.staging, 0);
            require(ok)?;
            Ok(&self.pixels)
        }
    }
}
