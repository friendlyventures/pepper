//! Trusted broker only. Direct2D owns a borderless,
//! disabled child in the space reserved between the call controls.
use super::super::Size;
use super::{
    Bounds, Check, Inset, clock,
    wire::{Header, Track, View},
};
use std::{
    sync::mpsc::{Receiver, RecvTimeoutError},
    time::Duration,
};
use windows::{
    Win32::{
        Foundation::{HWND, POINT, RECT},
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

// The selected monitor can change when either call window is moved.
// Unknown or virtual refresh rates don't qualify for 60 fps.
pub(super) fn fast_display(raw: u64) -> bool {
    use windows::Win32::Graphics::Gdi::*;
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    let mut mode = DEVMODEW {
        dmSize: size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    unsafe {
        let monitor = MonitorFromWindow(HWND(raw as _), MONITOR_DEFAULTTONULL);
        !monitor.0.is_null()
            && GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool()
            && EnumDisplaySettingsW(
                windows::core::PCWSTR(info.szDevice.as_ptr()),
                ENUM_CURRENT_SETTINGS,
                &mut mode,
            )
            .as_bool()
            && mode.dmDisplayFrequency >= 59
    }
}

pub(super) fn valid_viewer(raw: u64, pid: u32) -> bool {
    let hwnd = HWND(raw as _);
    valid_host(raw, pid) && unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() }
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
            // Disabled child HWNDs are skipped during mouse targeting. Keep
            // drag, capture and snapping in the host, with no input forwarding.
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
                    // A remote picture and the local inset arrive separately.
                    // Waiting a refresh for each upload caps a duplex call at
                    // half the display rate and backs up the decoder pipe.
                    presentOptions: D2D1_PRESENT_OPTIONS_IMMEDIATELY,
                    pixelSize: D2D_SIZE_U {
                        width: 1,
                        height: 1,
                    },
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

    fn attached(&self) -> bool {
        valid_host(self.owner.0 as u64, self.pid)
            && unsafe { GetParent(self.child.0).ok() == Some(self.owner) }
    }

    // HWND render targets and their bitmaps are device-specific. Hide the
    // old child before creating a new one. Reuse the last validated pixels
    // of the same track so even a stationary desktop moves immediately.
    fn retarget(
        &mut self,
        main: u64,
        viewer: Option<u64>,
        channels: &mut [Channel],
    ) -> Check<bool> {
        let raw = viewer.unwrap_or(main);
        if raw == self.owner.0 as u64 && self.attached() {
            return Ok(true);
        }
        self.hide()?;
        if viewer.is_some() && !valid_viewer(raw, self.pid) {
            return Ok(false);
        }
        let next = match Self::new(raw, self.pid) {
            Ok(next) => next,
            Err(_) if viewer.is_some() && !valid_viewer(raw, self.pid) => return Ok(false),
            Err(error) => return Err(error),
        };
        for remote in channels {
            remote.bitmap = None;
            remote.brush = None;
            if let Some(size) = remote.size {
                remote.copy_pixels(&next.target, size, remote.track.is_some_and(|t| !t.screen))?;
            }
        }
        *self = next;
        Ok(true)
    }

    fn visible(&self, r: Bounds) -> Check<bool> {
        let mut bounds = RECT::default();
        unsafe {
            if !self.attached() || GetClientRect(self.owner, &mut bounds).is_err() {
                return Ok(false);
            }
            Ok(IsWindowVisible(self.owner).as_bool()
                && !IsIconic(self.owner).as_bool()
                && r.valid()
                && r.x + r.width as i32 <= bounds.right
                && r.y + r.height as i32 <= bounds.bottom)
        }
    }

    fn hide(&mut self) -> Check<()> {
        unsafe {
            if self.bounds.take().is_some() && self.attached() {
                let _ = ShowWindow(self.child.0, SW_HIDE);
                if IsWindowVisible(self.child.0).as_bool() {
                    return Err("Failed to hide surface".into());
                }
                self.target.BeginDraw();
                self.target.Clear(None);
                if let Err(error) = self.target.EndDraw(None, None)
                    && self.attached()
                {
                    return Err(error.into());
                }
            }
        }
        Ok(())
    }

    fn paint(
        &mut self,
        v: View,
        remote: &Channel,
        local: &Channel,
        peer: Option<&Channel>,
    ) -> Check<()> {
        let r = v.rect;
        // Never fall back to a full-size self-view over an incoming camera,
        // even while awaiting its first frame or measuring the drag target.
        let show_local = v.remote.is_none_or(|_| r.preview.is_some());
        if (remote.bitmap.is_none() && (!show_local || local.bitmap.is_none()))
            || !self.visible(r)?
        {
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
                let size = bitmap.GetPixelSize();
                let (clip, dest) = placement(
                    r,
                    size,
                    r.viewer.is_some() || v.remote.is_some_and(|k| k.screen),
                    None,
                );
                self.target
                    .PushAxisAlignedClip(&clip, D2D1_ANTIALIAS_MODE_ALIASED);
                self.target.DrawBitmap(
                    bitmap,
                    Some(&dest),
                    1.,
                    D2D1_BITMAP_INTERPOLATION_MODE_LINEAR,
                    None,
                );
                self.target.PopAxisAlignedClip();
            }
            if let Some(camera) = peer
                && let Some(inset) = peer_inset(r)
            {
                self.paint_camera(r, camera, Some(inset), false);
            }
            if show_local {
                self.paint_camera(r, local, v.remote.and(r.preview), true);
            }
            self.target.EndDraw(None, None)?;
            if self.bounds.is_none() {
                // A hidden console launch may override the process's first
                // ShowWindow. Reveal only our validated, already-painted child.
                SetWindowPos(
                    self.child.0,
                    Some(HWND_TOP),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
                )?;
                if !IsWindowVisible(self.child.0).as_bool() {
                    return Err("Cannot show isolated video surface".into());
                }
            }
            self.bounds = Some(r);
        }
        Ok(())
    }
    fn paint_camera(&self, rect: Bounds, channel: &Channel, inset: Option<Inset>, mirror: bool) {
        let (Some(bitmap), Some(brush)) = (&channel.bitmap, &channel.brush) else {
            return;
        };
        unsafe {
            let size = bitmap.GetPixelSize();
            let (clip, dest) = placement(rect, size, false, inset);
            let mut transform = D2D1_BRUSH_PROPERTIES::default().transform;
            let scale = (dest.right - dest.left) / size.width as f32;
            transform.M11 = if mirror { -scale } else { scale };
            transform.M22 = (dest.bottom - dest.top) / size.height as f32;
            transform.M31 = if mirror { dest.right } else { dest.left };
            transform.M32 = dest.top;
            brush.SetTransform(&transform);
            let radius = if inset.is_some() {
                0.12 * (clip.right - clip.left).min(clip.bottom - clip.top)
            } else {
                0.
            };
            self.target.FillRoundedRectangle(
                &D2D1_ROUNDED_RECT {
                    rect: clip,
                    radiusX: radius,
                    radiusY: radius,
                },
                brush,
            );
        }
    }
}

// Keep the second face inside the scene, independent of screen zoom.
// A detached viewer must never cover shared content with a camera tile.
pub(super) fn peer_inset(r: Bounds) -> Option<Inset> {
    let width = (r.width / 4).min(r.height / 3).min(288);
    if r.viewer.is_some() || width < 32 {
        return None;
    }
    let height = width * 3 / 4;
    let margin = (width / 10).clamp(4, 16);
    let mut tile = Inset {
        x: r.width - width - margin,
        y: margin,
        width,
        height,
    };
    if let Some(p) = r.preview {
        if p.x + p.width / 2 >= r.width / 2 {
            tile.x = margin;
        }
        if p.y + p.height / 2 < r.height / 2 {
            tile.y = r.height - height - margin;
        }
        if p.x < tile.x + width
            && tile.x < p.x + p.width
            && p.y < tile.y + height
            && tile.y < p.y + p.height
        {
            return None;
        }
    }
    Some(tile)
}

fn placement(
    r: Bounds,
    size: D2D_SIZE_U,
    screen: bool,
    inset: Option<Inset>,
) -> (D2D_RECT_F, D2D_RECT_F) {
    let (w, h) = (r.width as f32, r.height as f32);
    let mut clip = D2D_RECT_F {
        left: 0.,
        top: 0.,
        right: w,
        bottom: h,
    };
    if let Some(p) = inset {
        clip.left = p.x as f32;
        clip.top = p.y as f32;
        clip.right = clip.left + p.width as f32;
        clip.bottom = clip.top + p.height as f32;
    }
    let (cw, ch) = (clip.right - clip.left, clip.bottom - clip.top);
    let sx = cw / size.width as f32;
    let sy = ch / size.height as f32;
    // Match cameraFit in mobile/callPreview.ts. Only an inset preview
    // always fills. A portrait call should show the whole landscape frame.
    let close = (cw / ch - size.width as f32 / size.height as f32).abs() < 0.15;
    let scale = if screen {
        sx.min(sy) * r.zoom
    } else if inset.is_some() || close {
        sx.max(sy)
    } else {
        sx.min(sy)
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
    // The mirrored local brush clamps its edge pixels outside dest.
    // Limit its paint rectangle to the image, leaving any margins clear.
    if !screen && inset.is_none() && !close {
        clip = dest;
    }
    (clip, dest)
}

#[cfg(test)]
#[test]
fn moving_self_view_keeps_remote_geometry_and_rejects_out_of_bounds_previews() {
    let mut scene = serde_json::json!({
        "x": 211, "y": 53, "width": 600, "height": 400,
        "zoom": 1.0, "panX": 0.0, "panY": 0.0,
    });
    let base: Bounds = serde_json::from_value(scene.clone()).unwrap();
    let camera = D2D_SIZE_U {
        width: 1280,
        height: 720,
    };
    let full = placement(base, camera, false, None);
    assert_eq!(full.0, full.1);
    let (_, shared) = placement(base, camera, true, None);
    assert_eq!(full.1, shared);
    assert!(shared.top > 0. && shared.bottom < 400.);
    let similar = D2D_SIZE_U {
        width: 1280,
        height: 800,
    };
    let (clip, filled) = placement(base, similar, false, None);
    assert_eq!((clip.left, clip.right), (0., 600.));
    assert!(filled.left < 0. && filled.right > 600.);
    let (_, fitted) = placement(base, similar, true, None);
    assert!(fitted.top > 0. && fitted.bottom < 400.);
    for (x, y) in [(0, 0), (182, 143), (480, 0), (0, 240), (480, 240)] {
        scene["preview"] = serde_json::json!({"x":x, "y":y, "width":120, "height":160});
        let r: Bounds = serde_json::from_value(scene.clone()).unwrap();
        assert!(r.valid());
        assert_eq!(placement(r, camera, false, None), full);
        let (clip, dest) = placement(r, camera, false, r.preview);
        assert_eq!(
            (clip.left, clip.top, clip.right, clip.bottom),
            (x as f32, y as f32, (x + 120) as f32, (y + 160) as f32)
        );
        assert!(dest.left < clip.left && dest.right > clip.right);
    }
    for (x, y, w) in [(481, 0, 120), (0, 241, 120), (0, 0, 0), (u32::MAX, 0, 120)] {
        scene["preview"] = serde_json::json!({"x":x, "y":y, "width":w, "height":160});
        assert!(
            !serde_json::from_value::<Bounds>(scene.clone())
                .unwrap()
                .valid()
        );
    }
}

#[derive(Default)]
struct Channel {
    track: Option<Track>,
    bitmap: Option<ID2D1Bitmap>,
    brush: Option<ID2D1BitmapBrush>,
    size: Option<Size>,
    buffer: Vec<u8>,
}

impl Channel {
    fn select(&mut self, track: Option<Track>) {
        if self.track != track {
            *self = Self {
                track,
                ..Default::default()
            };
        }
    }

    fn upload(
        &mut self,
        target: &ID2D1HwndRenderTarget,
        size: Size,
        nv12: &[u8],
        local: bool,
    ) -> Check<()> {
        if self.size != Some(size) {
            self.brush = None;
            self.bitmap = None;
            self.size = Some(size);
        }
        convert(nv12, size, &mut self.buffer)?;
        self.copy_pixels(target, size, local)
    }

    fn copy_pixels(
        &mut self,
        target: &ID2D1HwndRenderTarget,
        size: Size,
        local: bool,
    ) -> Check<()> {
        if !size.valid() || self.buffer.len() != (size.width * size.height * 4) as usize {
            return Err("Invalid cached pixels".into());
        }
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
                let bitmap = target.CreateBitmap(
                    D2D_SIZE_U {
                        width: size.width,
                        height: size.height,
                    },
                    Some(data),
                    pitch,
                    &props,
                )?;
                if local {
                    self.brush = Some(target.CreateBitmapBrush(&bitmap, None, None)?);
                }
                self.bitmap = Some(bitmap);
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
    live: impl Fn() -> bool,
    visible: impl Fn() -> bool,
    ack: impl Fn() -> Check<()>,
    painted: impl Fn([Option<(Track, Size)>; 2], Option<Track>) -> Check<()>,
) -> Check<()> {
    let mut panel = Panel::new(hwnd, pid)?;
    let mut remotes = [Channel::default(), Channel::default()];
    let mut local = Channel::default();
    let mut view = None;
    let mut until = 0;
    ack()?;
    loop {
        if !live() || !valid_host(hwnd, pid) {
            panel.hide()?;
            return Ok(());
        }
        let mut repaint = false;
        let mut remote_frame = None;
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
                let mut next =
                    new.filter(|v| v.rect.valid() && expiry > now && expiry <= now + 400);
                for (channel, track) in remotes
                    .iter_mut()
                    .zip(next.map(View::remotes).unwrap_or_default())
                {
                    channel.select(track);
                }
                local.select(next.and_then(|v| v.local));
                if let Some(v) = next
                    && !panel.retarget(hwnd, v.rect.viewer, &mut remotes)?
                {
                    for channel in &mut remotes {
                        channel.select(None);
                    }
                    next = None;
                }
                until = expiry;
                repaint |= view != next;
                view = next;
                if view.is_none() {
                    panel.hide()?;
                    painted([None; 2], None)?;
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
                    ..
                },
                pixels,
            )) => {
                let channel = if is_local {
                    &mut local
                } else {
                    &mut remotes[usize::from(track.screen)]
                };
                if clock() < until && channel.track == Some(track) && visible() {
                    channel.upload(
                        &panel.target,
                        Size {
                            width: width.into(),
                            height: height.into(),
                        },
                        &pixels,
                        !track.screen,
                    )?;
                    remote_frame = (!is_local).then_some(track);
                    repaint = true;
                }
            }
            Ok(_) => return Err("Unexpected owner change".into()),
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
        }
        if let Some(v) = view {
            if !visible() || clock() >= until || !panel.visible(v.rect)? {
                panel.hide()?;
                for channel in &mut remotes {
                    channel.select(None);
                }
                local.select(None);
                view = None;
                painted([None; 2], None)?;
            } else if repaint {
                // The user can close the detached window during SetWindowPos
                // or EndDraw. Losing that HWND must not retire the call.
                let remote = &remotes[usize::from(v.remote.is_some_and(|t| t.screen))];
                let peer = v.inset.map(|_| &remotes[0]);
                if let Err(error) = panel.paint(v, remote, &local, peer) {
                    if v.rect.viewer.is_none_or(|raw| valid_viewer(raw, pid)) {
                        return Err(error);
                    }
                    panel.hide()?;
                    for channel in &mut remotes {
                        channel.select(None);
                    }
                    view = None;
                    painted([None; 2], None)?;
                    continue;
                }
                painted(
                    remotes
                        .each_ref()
                        .map(|ch| panel.bounds.and(ch.track.zip(ch.size))),
                    remote_frame,
                )?;
            }
        }
    }
}

// The synthetic test uses the same trusted target, layout, hide and
// upload path with images decoded only inside the restricted worker.
pub(super) fn check(
    hwnd: u64,
    pid: u32,
    first: &[u8],
    restored: &[u8],
    stage: &mut i32,
) -> Check<()> {
    *stage = 11;
    let mut panel = Panel::new(hwnd, pid)?;
    let size = super::pixels::PROOF;
    let track = Some(Track {
        generation: 1,
        epoch: 1,
        screen: true,
    });
    let mut remote = Channel {
        track,
        ..Default::default()
    };
    *stage = 14;
    remote.upload(&panel.target, size, first, false)?;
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
            preview: None,
            viewer: None,
        };
        *stage = 15;
        panel.paint(
            View {
                rect,
                local: None,
                remote: track,
                inset: None,
            },
            &remote,
            &Channel::default(),
            None,
        )?;
        *stage = 16;
        let mut actual = RECT::default();
        unsafe {
            GetClientRect(panel.child.0, &mut actual)?;
            let point = POINT { x: x + 1, y: y + 1 };
            if ChildWindowFromPointEx(panel.owner, point, CWP_ALL) != panel.child.0
                || ChildWindowFromPointEx(panel.owner, point, CWP_SKIPDISABLED) != panel.owner
            {
                return Err("Video panel intercepted host input".into());
            }
        }
        if panel.bounds != Some(rect)
            || actual.right != width as i32
            || actual.bottom != height as i32
        {
            return Err("Unexpected panel geometry".into());
        }
    }
    *stage = 17;
    panel.hide()?;
    *stage = 18;
    remote.select(None);
    remote.select(track);
    remote.upload(&panel.target, size, restored, false)?;
    let rect = Bounds {
        x: 0,
        y: 0,
        width: 160,
        height: 90,
        zoom: 1.,
        pan_x: 0.,
        pan_y: 0.,
        preview: None,
        viewer: None,
    };
    panel.paint(
        View {
            rect,
            local: None,
            remote: track,
            inset: None,
        },
        &remote,
        &Channel::default(),
        None,
    )?;
    if panel.bounds != Some(rect) || first != restored {
        return Err("Static restore failed".into());
    }
    // Exercise camera composition on the same offscreen HWND, moving
    // the cached self-view without changing the remote track or texture.
    let camera = track.map(|t| Track { screen: false, ..t });
    let mut local = Channel {
        track: camera,
        ..Default::default()
    };
    local.upload(&panel.target, size, first, true)?;
    let mut peer = Channel {
        track: camera,
        ..Default::default()
    };
    peer.upload(&panel.target, size, restored, true)?;
    // Same epoch, three independent channel bindings and no renderer pixels.
    let dual = Bounds {
        width: 240,
        height: 180,
        preview: Some(Inset {
            x: 8,
            y: 8,
            width: 48,
            height: 36,
        }),
        ..rect
    };
    panel.paint(
        View {
            rect: dual,
            local: camera,
            remote: track,
            inset: camera,
        },
        &remote,
        &local,
        Some(&peer),
    )?;
    if panel.bounds != Some(dual) {
        return Err("Concurrent display failed".into());
    }
    remote.track = camera;
    for (x, y) in [(8, 8), (104, 46)] {
        let preview = Some(Inset {
            x,
            y,
            width: 48,
            height: 36,
        });
        panel.paint(
            View {
                rect: Bounds { preview, ..rect },
                local: camera,
                remote: camera,
                inset: None,
            },
            &remote,
            &local,
            None,
        )?;
    }
    panel.hide()
}

#[cfg(test)]
#[test]
fn detached_window_reuses_static_pixels_then_closes_during_reattach() -> Check<()> {
    let host = || -> Check<Child> {
        unsafe {
            let hwnd = Child(CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                w!("STATIC"),
                None,
                WS_POPUP,
                -30000,
                -30000,
                320,
                240,
                None,
                None,
                None,
                None,
            )?);
            SetWindowPos(
                hwnd.0,
                None,
                0,
                0,
                0,
                0,
                SWP_NOZORDER | SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE,
            )?;
            Ok(hwnd)
        }
    };
    let main = host()?;
    let viewer = host()?;
    let pid = std::process::id();
    let owner = main.0.0 as u64;
    let other = viewer.0.0 as u64;
    let mut panel = Panel::new(owner, pid)?;
    let mut rect = Bounds {
        x: 0,
        y: 0,
        width: 160,
        height: 90,
        zoom: 1.,
        pan_x: 0.,
        pan_y: 0.,
        preview: None,
        viewer: None,
    };
    assert!(!rect.for_viewer(&owner.to_string(), owner, pid));
    assert!(!rect.for_viewer(&other.to_string(), owner, pid + 1));
    assert!(!rect.for_viewer(&format!("0{other}"), owner, pid));
    assert!(!rect.for_viewer(&(panel.child.0.0 as u64).to_string(), owner, pid));
    let track = Some(Track {
        generation: 1,
        epoch: 7,
        screen: true,
    });
    let mut remote = Channel {
        track,
        ..Default::default()
    };
    let size = Size {
        width: 16,
        height: 16,
    };
    remote.upload(&panel.target, size, &[128; 384], false)?;
    let pixels = remote.buffer.as_ptr();
    let paint = |panel: &mut Panel, r, remote: &Channel| -> Check<()> {
        panel.paint(
            View {
                rect: r,
                local: None,
                remote: track,
                inset: None,
            },
            remote,
            &Channel::default(),
            None,
        )?;
        assert_eq!(panel.bounds, Some(r));
        assert!(unsafe { IsWindowVisible(panel.child.0).as_bool() });
        assert_eq!(remote.buffer.as_ptr(), pixels);
        Ok(())
    };
    paint(&mut panel, rect, &remote)?;
    let mut detached = rect;
    assert!(detached.for_viewer(&other.to_string(), owner, pid));
    assert!(panel.retarget(owner, detached.viewer, std::slice::from_mut(&mut remote))?);
    paint(&mut panel, detached, &remote)?;
    assert_eq!(panel.owner, viewer.0);
    assert!(unsafe { GetWindow(main.0, GW_CHILD).is_err() });
    drop(viewer);
    assert!(!valid_viewer(other, pid));
    assert!(panel.retarget(owner, None, std::slice::from_mut(&mut remote))?);
    paint(&mut panel, rect, &remote)?;
    assert_eq!(panel.owner, main.0);
    panel.hide()
}
