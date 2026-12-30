use super::*;

#[test]
fn opening_deltas_survive_buffering_and_static_scenes_still_recover() {
    let mut repair = PaintRecovery::default();
    repair.new_scene(0);
    assert!(!repair.request(0, false));
    // A late first IDR needs the following deltas to release pixels.
    repair.first_idr(300);
    for now in (300..500).step_by(33) {
        assert!(!repair.request(now, false));
    }
    assert!(!repair.request(2000, true));
    // After restoring a hidden stationary desktop there may be no further input.
    repair.new_scene(3000);
    assert!(repair.request(3320, false));
    repair.first_idr(3350);
    assert!(!repair.request(3710, false));
    assert!(repair.request(4320, false));
    assert!(!repair.request(5500, true));
    assert!(repair.request(5501, false));
}

#[test]
fn local_preview_needs_a_fresh_keyframe_on_restore_or_frame_loss() {
    let mut preview = Preview::default();
    let camera = Track {
        generation: 1,
        epoch: 2,
        screen: false,
    };
    let delta = Metadata {
        generation: 1,
        epoch: 2,
        kind: 1,
        ..Default::default()
    };
    let idr = Metadata {
        keyframe: 1,
        ..delta
    };
    assert!(preview.queue(idr, &[1]));
    assert!(preview.queued.is_none());
    preview.select(Some(camera));
    assert!(!preview.queue(delta, &[2]));
    assert!(preview.queue(idr, &[3]));
    assert!(!preview.queue(delta, &[4]));
    assert_eq!(preview.queued.take().unwrap().1, [3]);
    assert!(!preview.queue(delta, &[5]));
    assert!(preview.queue(idr, &[6]));
    preview.select(None);
    preview.select(Some(camera));
    assert!(preview.queued.is_none());
    assert!(!preview.queue(delta, &[7]));
    for stale in [
        Metadata {
            generation: 2,
            ..idr
        },
        Metadata { epoch: 3, ..idr },
        Metadata { kind: 2, ..idr },
    ] {
        assert!(preview.queue(stale, &[8]));
        assert!(preview.queued.is_none());
    }
    assert!(preview.queue(idr, &[9]));
    assert_eq!(preview.queued.take().unwrap().1, [9]);
    assert!(preview.queue(delta, &[10]));
}

#[test]
fn remote_sharing_removes_the_local_camera_and_unready_calls_hide() {
    let rect = Bounds {
        x: 5,
        y: 8,
        width: 360,
        height: 280,
        zoom: 2.,
        pan_x: 5.,
        pan_y: -15.,
        preview: None,
        viewer: None,
    };
    assert!(rect.valid());
    assert!(
        !Bounds {
            x: i32::MAX,
            ..rect
        }
        .valid()
    );
    assert!(
        !Bounds {
            zoom: f32::NAN,
            ..rect
        }
        .valid()
    );
    let status = |ready| Status {
        dual: false,
        local_camera: true,
        remote_camera: false,
        ready,
        generation: 1,
        remote: "screen".into(),
        remote_epoch: 2,
        local: "camera".into(),
        epoch: 3,
    };
    assert!(status(false).view(rect, None, [true; 2]).is_none());
    let view = status(true).view(rect, None, [true; 2]).unwrap();
    assert!(view.local.is_none());
    assert!(view.remote.unwrap().screen);
    assert!(
        Status {
            remote: "camera".into(),
            ..status(true)
        }
        .view(rect, None, [true; 2])
        .unwrap()
        .local
        .is_some()
    );
}

#[test]
fn detached_scene_is_receive_only_and_cannot_take_a_viewer_from_renderer_bounds() {
    let mut raw = serde_json::json!({
        "x":0,"y":0,"width":160,"height":90,"zoom":1.0,"panX":0.0,"panY":0.0,"viewer":42
    });
    assert!(serde_json::from_value::<Bounds>(raw.clone()).is_err());
    raw.as_object_mut().unwrap().remove("viewer");
    let mut rect: Bounds = serde_json::from_value(raw.clone()).unwrap();
    rect.viewer = Some(42);
    assert_eq!(serde_json::to_value(rect).unwrap(), raw);
    let status = |remote: &str| Status {
        dual: false,
        local_camera: true,
        remote_camera: false,
        generation: 1,
        ready: true,
        remote: remote.into(),
        remote_epoch: 2,
        local: "camera".into(),
        epoch: 3,
    };
    assert!(status("off").view(rect, None, [true; 2]).is_none());
    for kind in ["camera", "screen"] {
        let v = status(kind).view(rect, None, [true; 2]).unwrap();
        assert!(v.local.is_none());
        assert!(v.remote.is_some());
    }
}

#[test]
fn worker_rejects_oversized_and_truncated_packets() {
    let packet = |len| Header::Picture {
        local: false,
        track: Track {
            generation: 1,
            epoch: 2,
            screen: true,
        },
        width: 320,
        height: 160,
        idr: true,
        timestamp: 0,
        len,
    };
    let mut bytes = Vec::new();
    packet(3).send(&mut bytes, &[1, 2, 3]).unwrap();
    assert_eq!(Header::read(&mut bytes.as_slice()).unwrap().1, [1, 2, 3]);
    bytes.pop();
    assert!(Header::read(&mut bytes.as_slice()).is_err());
    assert!(Header::read(&mut [255, 255].as_slice()).is_err());
    let info = serde_json::to_vec(&packet(annex_b::MAX_UNIT + 1)).unwrap();
    let mut oversized = (info.len() as u16).to_le_bytes().to_vec();
    oversized.extend(info);
    assert_eq!(
        Header::read(&mut oversized.as_slice())
            .unwrap_err()
            .to_string(),
        "Invalid access unit size"
    );
}

#[test]
fn concurrent_share_preserves_both_cameras_and_latches_revocation() {
    let rect = Bounds {
        x: 0,
        y: 0,
        width: 800,
        height: 480,
        zoom: 1.,
        pan_x: 0.,
        pan_y: 0.,
        preview: Some(Inset {
            x: 640,
            y: 8,
            width: 144,
            height: 108,
        }),
        viewer: None,
    };
    let peer = display::peer_inset(rect).unwrap();
    assert!(peer.x + peer.width < 640 && peer.y > 116);
    let call = || Status {
        ready: true,
        generation: 1,
        dual: true,
        remote_camera: true,
        local_camera: true,
        remote: "screen".into(),
        remote_epoch: 2,
        local: "screen".into(),
        epoch: 4,
    };
    let camera = || Status {
        remote: "camera".into(),
        remote_epoch: 1,
        local: "camera".into(),
        epoch: 3,
        ..call()
    };
    let view = call().view(rect, Some(camera()), [true; 2]).unwrap();
    assert_eq!(view.local.unwrap().epoch, 3);
    assert_eq!(
        view.remotes().map(|t| t.map(|k| k.epoch)),
        [Some(1), Some(2)]
    );
    let moved = call()
        .view(
            Bounds {
                viewer: Some(31),
                ..rect
            },
            Some(camera()),
            [true; 2],
        )
        .unwrap();
    assert!(moved.local.is_none() && moved.inset.is_none() && moved.remote.unwrap().screen);
    let stale = call()
        .view(
            rect,
            Some(Status {
                generation: 2,
                ..camera()
            }),
            [true; 2],
        )
        .unwrap();
    assert!(stale.local.is_none() && stale.inset.is_none());
    let mut session = State::default();
    assert!(!session.restrict([true, true]));
    assert!(session.restrict([false, true]));
    assert!(!session.restrict([true, true]));
    let withdrawn = call()
        .view(rect, Some(camera()), session.receive.unwrap())
        .unwrap();
    assert!(withdrawn.inset.is_none() && withdrawn.remote.unwrap().screen);
    let fallback = call().view(rect, Some(camera()), [true, false]).unwrap();
    assert_eq!(fallback.remote.unwrap().epoch, 1);
}
