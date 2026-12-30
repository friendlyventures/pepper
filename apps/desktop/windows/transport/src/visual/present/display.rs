//! This module runs only in the AppContainer. Direct2D owns a borderless,
//! disabled child in the space reserved between the call controls.
use super::super::{Decoder, Foundation, Picture, Size};
use super::{
    Bounds, Check, clock,
    wire::{Header, Track, View},
};
use std::{
    sync::mpsc::{Receiver, RecvTimeoutError},
    time::Duration,
};
use windows::{
    Win32::{
        Foundation::{HWND, RECT},
        Graphics::{
            Direct2D::{Common::*, *},
            Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
        },
        UI::{HiDpi::*, WindowsAndMessaging::*},
    },
    core::w,
};

pub fn valid_host(raw: u64, pid: u32) -> bool {
    let hwnd = HWND(raw as _);
    let mut owner = 0;
    unsafe {
        raw != 0
            && raw as usize as u64 == raw
            && pid != 0
            && IsWindow(Some(hwnd)).as_bool()
            && GetWindowThreadProcessId(hwnd, Some(&mut owner)) != 0
            && owner == pid
            && GetAncestor(hwnd, GA_ROOT) == hwnd
    }
}

struct Child(HWND);
impl Drop for Child {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}
struct Panel {
    owner: HWND,
    pid: u32,
    target: ID2D1HwndRenderTarget,
    child: Child,
    bounds: Option<Bounds>,
}

impl Panel {
    fn new(raw: u64, pid: u32) -> Check<Self> {
        if !valid_host(raw, pid) {
            return Err("Invalid video host".into());
        }
        let owner = HWND(raw as _);
        unsafe {
            // Dedicated GUI thread exits with this worker. Match the owner at
            // creation, never reparent a window or change a message filter.
            let dpi = GetWindowDpiAwarenessContext(owner);
            // -1 means DPI_AWARENESS_CONTEXT_UNAWARE, a valid prior context.
            if dpi.0.is_null() || SetThreadDpiAwarenessContext(dpi).0.is_null() {
                return Err("DPI mismatch".into());
            }
            let child = Child(CreateWindowExW(
                WS_EX_NOACTIVATE,
                w!("STATIC"),
                None,
                WS_CHILD | WS_DISABLED | WS_CLIPSIBLINGS,
                0,
                0,
                1,
                1,
                Some(owner),
                None,
                None,
                None,
            )?);
            if GetParent(child.0)? != owner {
                return Err("Unexpected parent".into());
            }
            let factory: ID2D1Factory = D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED, None)?;
            let target = factory.CreateHwndRenderTarget(
                &D2D1_RENDER_TARGET_PROPERTIES {
                    dpiX: 96.,
                    dpiY: 96.,
                    ..Default::default()
                },
                &D2D1_HWND_RENDER_TARGET_PROPERTIES {
                    hwnd: child.0,
                    pixelSize: D2D_SIZE_U {
                        width: 1,
                        height: 1,
                    },
                    ..Default::default()
                },
            )?;
            Ok(Self {
                owner,
                pid,
                child,
                target,
                bounds: None,
            })
        }
    }

    fn visible(&self, r: Bounds) -> Check<bool> {
        let mut bounds = RECT::default();
        unsafe {
            if !valid_host(self.owner.0 as u64, self.pid) || GetParent(self.child.0)? != self.owner
            {
                return Err("Lost host".into());
            }
            GetClientRect(self.owner, &mut bounds)?;
            Ok(IsWindowVisible(self.owner).as_bool()
                && !IsIconic(self.owner).as_bool()
                && r.valid()
                && r.x + r.width as i32 <= bounds.right
                && r.y + r.height as i32 <= bounds.bottom)
        }
    }

    fn hide(&mut self) -> Check<()> {
        unsafe {
            if self.bounds.take().is_some() {
                let _ = ShowWindow(self.child.0, SW_HIDE);
                if IsWindowVisible(self.child.0).as_bool() {
                    return Err("Failed to hide surface".into());
                }
                self.target.BeginDraw();
                self.target.Clear(None);
                self.target.EndDraw(None, None)?;
            }
        }
        Ok(())
    }

    fn paint(&mut self, v: View, remote: &Channel, local: &Channel) -> Check<()> {
        let r = v.rect;
        if (remote.bitmap.is_none() && local.bitmap.is_none()) || !self.visible(r)? {
            return self.hide();
        }
        unsafe {
            let moved = self
                .bounds
                .is_none_or(|p| (p.x, p.y, p.width, p.height) != (r.x, r.y, r.width, r.height));
            if moved {
                SetWindowPos(
                    self.child.0,
                    Some(HWND_TOP),
                    r.x,
                    r.y,
                    r.width as i32,
                    r.height as i32,
                    SWP_NOACTIVATE | SWP_NOCOPYBITS,
                )?;
                self.target.Resize(&D2D_SIZE_U {
                    width: r.width,
                    height: r.height,
                })?;
            }
            self.target.BeginDraw();
            self.target.Clear(Some(&D2D1_COLOR_F {
                r: 0.,
                g: 0.,
                b: 0.,
                a: 1.,
            }));
            if let Some(bitmap) = &remote.bitmap {
                draw(
                    &self.target,
                    bitmap,
                    r,
                    remote.track.is_some_and(|k| k.screen),
                    false,
                );
            }
            if let Some(bitmap) = &local.bitmap
                && !remote.track.is_some_and(|t| t.screen)
            {
                draw(&self.target, bitmap, r, false, v.remote.is_some());
            }
            self.target.EndDraw(None, None)?;
            if self.bounds.is_none() {
                let _ = ShowWindow(self.child.0, SW_SHOWNOACTIVATE);
                if !IsWindowVisible(self.child.0).as_bool() {
                    return Err("Cannot show isolated video surface".into());
                }
            }
            self.bounds = Some(r);
        }
        Ok(())
    }
}

fn draw(target: &ID2D1HwndRenderTarget, bitmap: &ID2D1Bitmap, r: Bounds, screen: bool, pip: bool) {
    let size = unsafe { bitmap.GetPixelSize() };
    let (w, h) = (r.width as f32, r.height as f32);
    let mut clip = D2D_RECT_F {
        left: 0.,
        top: 0.,
        right: w,
        bottom: h,
    };
    if pip {
        if w < 128. || h < 96. {
            return;
        }
        let width = (w * 0.26).clamp(80., 160.).min(h * 0.6);
        clip.right = w - 12.;
        clip.left = clip.right - width;
        clip.bottom = h - 12.;
        clip.top = clip.bottom - width * 0.75;
    }
    let (cw, ch) = (clip.right - clip.left, clip.bottom - clip.top);
    let sx = cw / size.width as f32;
    let sy = ch / size.height as f32;
    let scale = if screen {
        sx.min(sy) * r.zoom
    } else {
        sx.max(sy)
    };
    let (width, height) = (scale * size.width as f32, scale * size.height as f32);
    let offset = |space: f32, pan: f32| {
        let limit = (-space * 0.5).max(0.);
        space * 0.5 + if screen { pan.clamp(-limit, limit) } else { 0. }
    };
    let left = clip.left + offset(cw - width, r.pan_x);
    let top = clip.top + offset(ch - height, r.pan_y);
    let dest = D2D_RECT_F {
        left,
        top,
        right: left + width,
        bottom: top + height,
    };
    unsafe {
        target.PushAxisAlignedClip(&clip, D2D1_ANTIALIAS_MODE_ALIASED);
        target.DrawBitmap(
            bitmap,
            Some(&dest),
            1.,
            D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
            None,
        );
        target.PopAxisAlignedClip();
    }
}

#[derive(Default)]
struct Channel<'a> {
    track: Option<Track>,
    decoder: Option<Decoder<'a>>,
    bitmap: Option<ID2D1Bitmap>,
    size: Option<Size>,
    buffer: Vec<u8>,
}

impl<'a> Channel<'a> {
    fn select(&mut self, track: Option<Track>) {
        if self.track != track {
            *self = Self {
                track,
                ..Default::default()
            };
        }
    }

    fn receive(
        &mut self,
        rt: &'a Foundation,
        target: &ID2D1HwndRenderTarget,
        size: Size,
        picture: Picture,
    ) -> Check<bool> {
        if self.size != Some(size) {
            if !picture.keyframe {
                return Ok(false);
            }
            self.decoder = Some(Decoder::new(rt, size)?);
            self.bitmap = None;
            self.size = Some(size);
        }
        let decoder = self.decoder.as_mut().ok_or("No decoder")?;
        let Some(frame) = decoder.push(&picture)?.pop() else {
            return Ok(false);
        };
        self.upload(target, size, &frame.nv12)?;
        Ok(true)
    }

    fn upload(&mut self, target: &ID2D1HwndRenderTarget, size: Size, nv12: &[u8]) -> Check<()> {
        convert(nv12, size, &mut self.buffer)?;
        let data = self.buffer.as_ptr().cast();
        let pitch = size.width * 4;
        unsafe {
            if let Some(bitmap) = &self.bitmap {
                bitmap.CopyFromMemory(None, data, pitch)?;
            } else {
                let props = D2D1_BITMAP_PROPERTIES {
                    pixelFormat: D2D1_PIXEL_FORMAT {
                        format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        alphaMode: D2D1_ALPHA_MODE_IGNORE,
                    },
                    dpiX: 96.,
                    dpiY: 96.,
                };
                self.bitmap = Some(target.CreateBitmap(
                    D2D_SIZE_U {
                        width: size.width,
                        height: size.height,
                    },
                    Some(data),
                    pitch,
                    &props,
                )?);
            }
        }
        Ok(())
    }
}

// Limited-range NV12 to BGRA. Reuse one upload buffer per source.
fn convert(nv12: &[u8], size: Size, buffer: &mut Vec<u8>) -> Check<()> {
    if !size.valid() || nv12.len() != (size.width * size.height * 3 / 2) as usize {
        return Err("Invalid decoded NV12 frame".into());
    }
    let width = size.width as usize;
    let (y, uv) = nv12.split_at(width * size.height as usize);
    buffer.resize(y.len() * 4, 255);
    let clip = |v: i32| ((v + 128) >> 8).clamp(0, 255) as u8;
    for (row, (luma, dest)) in y
        .chunks_exact(width)
        .zip(buffer.chunks_exact_mut(4 * width))
        .enumerate()
    {
        let chroma = &uv[(row / 2) * width..][..width];
        for ((pair, pixels), c) in luma
            .as_chunks::<2>()
            .0
            .iter()
            .zip(dest.as_chunks_mut::<8>().0.iter_mut())
            .zip(chroma.as_chunks::<2>().0.iter())
        {
            let (u, v) = (c[0] as i32 - 128, c[1] as i32 - 128);
            for (sample, out) in pair.iter().zip(pixels.as_chunks_mut::<4>().0.iter_mut()) {
                let y = 298 * (*sample as i32 - 16);
                out[0] = clip(y + 516 * u);
                out[1] = clip(y - 100 * u - 208 * v);
                out[2] = clip(y + 409 * v);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn nv12_upload_checks_extent_and_reuses_opaque_pixels() {
    let size = Size {
        width: 16,
        height: 16,
    };
    let mut frame = vec![81; 256];
    frame.extend([90, 240].repeat(64));
    let mut buffer = Vec::new();
    convert(&frame, size, &mut buffer).unwrap();
    assert!(
        buffer
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| *p == [0, 0, 255, 255])
    );
    frame[..256].fill(16);
    frame[256..].fill(128);
    convert(&frame, size, &mut buffer).unwrap();
    assert!(
        buffer
            .as_chunks::<4>()
            .0
            .iter()
            .all(|p| *p == [0, 0, 0, 255])
    );
    assert!(convert(&frame[..383], size, &mut buffer).is_err());
}

pub fn run(
    hwnd: u64,
    pid: u32,
    rx: Receiver<(Header, Vec<u8>)>,
    ack: impl Fn() -> Check<()>,
) -> Check<()> {
    let rt = Foundation::start()?;
    let mut panel = Panel::new(hwnd, pid)?;
    let mut remote = Channel::default();
    let mut local = Channel::default();
    let mut view = None;
    let mut until = 0;
    ack()?;
    loop {
        let mut repaint = false;
        let mut msg = MSG::default();
        unsafe {
            for _ in 0..32 {
                if !PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                    break;
                }
                if msg.message == WM_QUIT {
                    return Ok(());
                }
                repaint |= msg.message == WM_PAINT;
                DispatchMessageW(&msg);
            }
        }
        match rx.recv_timeout(Duration::from_millis(12)) {
            Ok((
                Header::Scene {
                    view: new,
                    until: expiry,
                    ack: hide,
                },
                _,
            )) => {
                if hide && new.is_some() {
                    return Err("Invalid hide".into());
                }
                let now = clock();
                let next = new.filter(|v| v.rect.valid() && expiry > now && expiry <= now + 400);
                remote.select(next.and_then(|v| v.remote));
                local.select(next.and_then(|v| v.local));
                until = expiry;
                repaint |= view != next;
                view = next;
                if view.is_none() {
                    panel.hide()?;
                }
                if hide {
                    ack()?;
                }
            }
            Ok((
                Header::Picture {
                    local: is_local,
                    track,
                    width,
                    height,
                    idr,
                    timestamp,
                    ..
                },
                annex_b,
            )) => {
                let channel = if is_local { &mut local } else { &mut remote };
                if clock() < until && channel.track == Some(track) {
                    repaint |= channel.receive(
                        &rt,
                        &panel.target,
                        Size {
                            width: width.into(),
                            height: height.into(),
                        },
                        Picture {
                            timestamp_us: timestamp,
                            keyframe: idr,
                            annex_b,
                        },
                    )?;
                }
            }
            Ok(_) => return Err("Unexpected owner change".into()),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
        }
        if let Some(v) = view {
            if clock() >= until || !panel.visible(v.rect)? {
                panel.hide()?;
                remote.select(None);
                local.select(None);
                view = None;
            } else if repaint {
                panel.paint(v, &remote, &local)?;
            }
        }
    }
}

// Run only in the verified worker, against the broker's offscreen test HWND.
// Decode a fixed, local 160x90 IDR. Never open a media source or accept pixels.
pub(super) fn check(hwnd: u64, pid: u32, stage: &mut i32) -> Check<()> {
    *stage = 10;
    let rt = Foundation::start()?;
    *stage = 11;
    let mut panel = Panel::new(hwnd, pid)?;
    let size = Size {
        width: 160,
        height: 90,
    };
    *stage = 12;
    let mut decoder = Decoder::new(&rt, size)?;
    *stage = 13;
    let mut frames = decoder.push(&Picture {
        timestamp_us: 0,
        keyframe: true,
        annex_b: super::annex_b::RED.to_vec(),
    })?;
    frames.extend(decoder.finish()?);
    let [frame] = frames.as_slice() else {
        return Err("Invalid frame count".into());
    };
    let track = Some(Track {
        generation: 1,
        epoch: 1,
        screen: false,
    });
    let mut remote = Channel {
        track,
        ..Default::default()
    };
    *stage = 14;
    remote.upload(&panel.target, size, &frame.nv12)?;
    if !remote
        .buffer
        .as_chunks::<4>()
        .0
        .iter()
        .all(|p| p[0] < 16 && p[1] < 16 && p[2] > 239 && p[3] == 255)
    {
        return Err("Unexpected decoded pixels".into());
    }
    for (x, y, width, height) in [(0, 0, 160, 90), (8, 8, 240, 135)] {
        let rect = Bounds {
            x,
            y,
            width,
            height,
            zoom: 1.,
            pan_x: 0.,
            pan_y: 0.,
        };
        *stage = 15;
        panel.paint(
            View {
                rect,
                local: None,
                remote: track,
            },
            &remote,
            &Channel::default(),
        )?;
        *stage = 16;
        let mut actual = RECT::default();
        unsafe {
            GetClientRect(panel.child.0, &mut actual)?;
        }
        if panel.bounds != Some(rect)
            || actual.right != width as i32
            || actual.bottom != height as i32
        {
            return Err("Unexpected panel geometry".into());
        }
    }
    *stage = 17;
    panel.hide()
}
