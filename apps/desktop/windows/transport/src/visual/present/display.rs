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
        // Never fall back to a full-size self-view over an incoming camera,
        // even while awaiting its first frame or measuring the drag target.
        let show_local = v
            .remote
            .is_none_or(|track| !track.screen && r.preview.is_some());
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
                let (clip, dest) = placement(r, size, v.remote.is_some_and(|k| k.screen), None);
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
            if let (Some(bitmap), Some(brush)) = (&local.bitmap, &local.brush)
                && show_local
            {
                // Mirror only the self-view. The texture and brush stay
                // allocated as the preview moves; no pixel buffers change.
                let size = bitmap.GetPixelSize();
                let inset = v.remote.and(r.preview);
                let (clip, dest) = placement(r, size, false, inset);
                let mut transform = D2D1_BRUSH_PROPERTIES::default().transform;
                transform.M11 = (dest.left - dest.right) / size.width as f32;
                transform.M22 = (dest.bottom - dest.top) / size.height as f32;
                transform.M31 = dest.right;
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
    assert_eq!(
        (full.0.left, full.0.top, full.0.right, full.0.bottom),
        (0., 0., 600., 400.)
    );
    assert!(full.1.left < 0. && full.1.right > 600.);
    let (_, shared) = placement(base, camera, true, None);
    assert!(shared.top > 0. && shared.bottom < 400.);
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
    painted: impl Fn(Option<(Track, Size)>) -> Check<()>,
) -> Check<()> {
    let mut panel = Panel::new(hwnd, pid)?;
    let mut remote = Channel::default();
    let mut local = Channel::default();
    let mut view = None;
    let mut until = 0;
    ack()?;
    loop {
        if !live() {
            panel.hide()?;
            return Ok(());
        }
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
                    painted(None)?;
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
                let channel = if is_local { &mut local } else { &mut remote };
                if clock() < until && channel.track == Some(track) && visible() {
                    channel.upload(
                        &panel.target,
                        Size {
                            width: width.into(),
                            height: height.into(),
                        },
                        &pixels,
                        is_local,
                    )?;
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
                remote.select(None);
                local.select(None);
                view = None;
                painted(None)?;
            } else if repaint {
                panel.paint(v, &remote, &local)?;
                painted(remote.track.zip(remote.size))?;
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
    };
    panel.paint(
        View {
            rect,
            local: None,
            remote: track,
        },
        &remote,
        &Channel::default(),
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
            },
            &remote,
            &local,
        )?;
    }
    panel.hide()
}
