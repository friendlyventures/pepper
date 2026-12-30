//! Optional visual tracks in each direction on an authenticated direct call.
//! Voice /1 has one switchable track. On /2 bit 7 of the control code
//! and picture flags selects the screen track. Camera uses track zero.
//! The controller negotiates capability before binding and must drop the track
//! on route replacement. No listener, candidate exchange or home path here.
//!
//! A dedicated bidirectional stream exchanges a version hello, source changes
//! and requests for a fresh random access point. Each uni stream is exactly one
//! upright, low-delay H.264 Annex B access unit. All integers are big endian.
//! Audio alone uses DATAGRAM, which the pinned noq scheduler writes before
//! stream frames. Congestion is still shared. Limit video at the encoder too.

use super::*;
use iroh::endpoint::{QuicTransportConfigBuilder, RecvStream, SendStream, Side};
use std::collections::VecDeque;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use tokio::{
    sync::{Notify, watch},
    task::{AbortHandle, JoinSet},
    time::timeout,
};

pub const MAX_AU: usize = 512 * 1024;
const HELLO: &[u8] = b"pepper/avc/1";
const SCREEN_BIT: u8 = 0x80;
const BAD: ErrorKind = ErrorKind::InvalidData;
const LOST: ErrorKind = ErrorKind::NotConnected;
const DELTA: Duration = Duration::from_millis(120);
const IDR: Duration = Duration::from_millis(320);
// A receiver can consume a frame on time before its ACK reaches us.
const ACK_GRACE: Duration = Duration::from_millis(120);
// At 30 fps and 120 ms RTT, four frames can be in flight before credit
// returns. Allow the same short burst again while keeping the byte limits.
const IN_FLIGHT: u32 = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Camera,
    Screen,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Off,
    Paused(Kind),
    Live(Kind),
}

#[derive(Debug, PartialEq, Eq)]
pub struct Frame {
    pub kind: Kind,
    pub width: u16,
    pub height: u16,
    pub timestamp_us: u64,
    pub keyframe: bool,
    pub data: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Event {
    Ready,
    Source(Source),
    Frame(Frame),
    KeyframeRequested,
}

pub(super) fn configure(config: QuicTransportConfigBuilder) -> QuicTransportConfigBuilder {
    // No inbound uni credit until both peers agree on the control version.
    config
        .stream_receive_window((128u32 << 10).into())
        .receive_window((256u32 << 10).into())
        // A 5 Mbit/s screen can have 75 KB in flight at 120 ms RTT.
        .send_window(128 << 10)
}

impl VoiceEndpoint {
    pub async fn bind_video(id: &str, generation: u64, lifetime: Duration) -> Result<Self> {
        Self::create(id, generation, lifetime, false, true).await
    }
    pub async fn bind_video_loopback(
        id: &str,
        generation: u64,
        lifetime: Duration,
    ) -> Result<Self> {
        Self::create(id, generation, lifetime, true, true).await
    }
}

// A source change invalidates queued frames, even when cycling back to
// the same camera. Source changes and frames can arrive in either order.
#[derive(Clone, Copy, PartialEq, Eq)]
struct State {
    epoch: u64,
    source: Source,
}
const OFF: State = State {
    epoch: 0,
    source: Source::Off,
};

struct Packet {
    sequence: u64,
    epoch: u64,
    frame: Frame,
    deadline: Instant,
}

// Predictive pictures depend on their predecessors. Encoders and QUIC
// can deliver a short burst in one poll, even for steady 30 fps capture.
// Preserve that chain within the existing byte budget and packet deadlines.
// A fresh IDR supersedes the whole backlog. On overflow the sequence gap
// makes Decoder reject dependent pictures and request an independent one.
const MAX_BURST: usize = 4;

#[derive(Default)]
struct Pictures {
    queue: Mutex<VecDeque<Packet>>,
    changed: Notify,
}
impl Pictures {
    fn push(&self, packet: Packet) {
        let mut queue = self.queue.lock().unwrap();
        if packet.frame.keyframe
            || queue.len() >= MAX_BURST
            || queue.iter().map(|p| p.frame.data.len()).sum::<usize>() + packet.frame.data.len()
                > MAX_AU
        {
            queue.clear();
        }
        queue.push_back(packet);
        drop(queue);
        self.changed.notify_one();
    }

    async fn next(&self) -> Packet {
        loop {
            // Notify coalesces wakes. Drain pending pictures before waiting.
            if let Some(p) = self.queue.lock().unwrap().pop_front() {
                return p;
            }
            self.changed.notified().await;
        }
    }
}

#[derive(Default)]
struct Buffers {
    outgoing: Pictures,
    incoming: Pictures,
    force_encoder: Notify,
    ask_peer: Notify,
}

// Each lane owns separate source, refresh and dependency state. Sharing
// the connection and byte budget bounds the aggregate load on audio.
struct Lane {
    kind: Option<Kind>,
    local: watch::Receiver<State>,
    peer: watch::Sender<Option<State>>,
    io: Arc<Buffers>,
}

impl Lane {
    fn pair(kind: Option<Kind>, expires: Instant, closed: Arc<AtomicBool>) -> (Self, VideoSender) {
        let (local, source) = watch::channel(OFF);
        let (peer, remote) = watch::channel(None);
        let io = Arc::new(Buffers::default());
        let sender = VideoSender {
            kind,
            closed,
            buffers: io.clone(),
            local,
            remote,
            next: Arc::new(AtomicU64::new(1)),
            expires,
        };
        (
            Self {
                kind,
                local: source,
                peer,
                io,
            },
            sender,
        )
    }
}

fn permits(track: Option<Kind>, source: Source) -> bool {
    match source {
        Source::Off => true,
        Source::Live(kind) | Source::Paused(kind) => track.is_none_or(|k| k == kind),
    }
}

pub struct VideoTrack {
    worker: AbortHandle,
    screen: Option<Box<VideoTrack>>,
    sender: VideoSender,
    remote: watch::Receiver<Option<State>>,
    announced: Option<State>,
    decoded: Decoder,
    next_request: Instant,
}

#[derive(Clone)]
pub struct VideoSender {
    kind: Option<Kind>,
    closed: Arc<AtomicBool>,
    buffers: Arc<Buffers>,
    local: watch::Sender<State>,
    remote: watch::Receiver<Option<State>>,
    next: Arc<AtomicU64>,
    expires: Instant,
}

impl VoiceSession {
    /// Start at most once. Audio starts independently of this handshake.
    pub fn start_video(&self) -> Result<VideoTrack> {
        self.endpoint.check_live()?;
        if !self.endpoint.visual {
            return Err(ErrorKind::Unsupported.into());
        }
        let conn = self.connection.clone();
        // Iroh can select a faster direct address during the video handshake.
        // The connection is already bound to this peer, call and generation.
        // Losing a selected, usable IP still ends the track permanently.
        let loopback = self.endpoint.loopback;
        let direct = move |p: &iroh::endpoint::Path<'_>| {
            p.is_selected()
                && matches!(p.remote_addr(), TransportAddr::Ip(addr) if usable(addr, loopback))
        };
        if !conn.paths().iter().any(|p| direct(&p)) {
            return Err(LOST.into());
        }
        if self.video_started.swap(true, Ordering::Relaxed) {
            return Err(ErrorKind::AlreadyExists.into());
        }
        let expires = self.endpoint.expires;
        let closed = Arc::new(AtomicBool::new(false));
        let dual = conn.alpn() == DUAL_ALPN;
        let (primary, sender) = Lane::pair(dual.then_some(Kind::Camera), expires, closed.clone());
        let mut lanes = vec![primary];
        let screen = dual.then(|| {
            let (lane, sender) = Lane::pair(Some(Kind::Screen), expires, closed);
            lanes.push(lane);
            sender
        });
        let worker = tokio::spawn(async move {
            let mut paths = conn.paths_stream();
            tokio::select! {
                biased;
                _ = sleep_until(expires) => (),
                _ = conn.closed() => (),
                _ = paths.wait_none(direct) => (),
                _ = run(&conn, &lanes) => (),
            }
        });
        let track = |sender: VideoSender| VideoTrack {
            worker: worker.abort_handle(),
            screen: None,
            remote: sender.remote.clone(),
            sender,
            announced: None,
            decoded: Decoder::default(),
            next_request: Instant::now(),
        };
        let mut primary = track(sender);
        primary.screen = screen.map(|s| Box::new(track(s)));
        Ok(primary)
    }
}

impl Drop for VideoTrack {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Release);
        self.worker.abort();
    }
}

impl std::ops::Deref for VideoTrack {
    type Target = VideoSender;
    fn deref(&self) -> &VideoSender {
        &self.sender
    }
}
impl VideoSender {
    fn ended(&self) -> bool {
        Instant::now() >= self.expires
            || self.closed.load(Ordering::Acquire)
            || self.local.is_closed()
    }

    fn check(&self) -> Result<()> {
        if self.ended() {
            return Err(LOST.into());
        }
        if self.remote.borrow().is_none() {
            return Err(ErrorKind::WouldBlock.into());
        }
        Ok(())
    }

    /// State applies to the local encoder only. Both directions start off.
    /// Each Live starts a new epoch, including a restart of the same source.
    /// Serialize native encoder callbacks with source changes and discard
    /// callbacks from an old encoder before handing them to this track.
    pub fn set_source(&self, source: Source) -> Result<()> {
        self.check()?;
        if !permits(self.kind, source) {
            return Err(ErrorKind::InvalidInput.into());
        }
        self.local.send_if_modified(|s| {
            if s.source == source && !matches!(source, Source::Live(_)) {
                return false;
            }
            self.buffers.outgoing.queue.lock().unwrap().clear();
            *s = State {
                epoch: s.epoch + 1,
                source,
            };
            true
        });
        Ok(())
    }

    /// Nonblocking. A newer queued frame can supersede this one. Supply
    /// strictly increasing presentation timestamps within each epoch and
    /// start with an IDR including SPS and PPS. No reordered B frames.
    pub fn send(&self, frame: Frame) -> Result<()> {
        self.check()?;
        let state = *self.local.borrow();
        if state.source != Source::Live(frame.kind) || !valid(&frame) {
            return Err(ErrorKind::InvalidInput.into());
        }
        self.buffers.outgoing.push(Packet {
            sequence: self.next.fetch_add(1, Ordering::Relaxed),
            epoch: state.epoch,
            deadline: Instant::now() + if frame.keyframe { IDR } else { DELTA },
            frame,
        });
        Ok(())
    }

    pub fn request_keyframe(&self) -> Result<()> {
        self.check()?;
        self.buffers.ask_peer.notify_one();
        Ok(())
    }
}

impl VideoTrack {
    /// Take once before polling. Some means the primary track is for
    /// camera only. On a legacy connection the primary can switch sources.
    /// Both tracks share a lifetime. Drop either to close video, or use
    /// set_source(Off) to stop publishing only that source.
    pub fn take_screen(&mut self) -> Option<VideoTrack> {
        self.screen.take().map(|s| *s)
    }

    pub fn sender(&self) -> VideoSender {
        self.sender.clone()
    }
    /// Cancel safe. An error is terminal for video, never for audio.
    pub async fn recv(&mut self) -> Result<Event> {
        loop {
            if self.ended() {
                return Err(LOST.into());
            }
            let state = *self.remote.borrow_and_update();
            if let Some(s) = state {
                if self.announced.is_none() {
                    self.announced = Some(OFF);
                    return Ok(Event::Ready);
                }
                if self.announced != Some(s) {
                    self.announced = Some(s);
                    self.decoded = Decoder::default();
                    return Ok(Event::Source(s.source));
                }
            }
            tokio::select! {
                biased;
                update = self.remote.changed() => { update.map_err(|_| LOST)?; }
                // A congested camera may drop several deltas in succession.
                // Bound requests from both local drops and remote feedback.
                _ = async {
                    if Instant::now() < self.next_request { sleep_until(self.next_request).await; }
                    self.sender.buffers.force_encoder.notified().await
                } => {
                    if matches!(self.local.borrow().source, Source::Live(_)) {
                        self.next_request = Instant::now() + DELTA;
                        return Ok(Event::KeyframeRequested);
                    }
                }
                p = self.sender.buffers.incoming.next() => {
                    if Some(p.epoch) != state.map(|s| s.epoch) { continue; }
                    if self.decoded.accept(&p) { return Ok(Event::Frame(p.frame)); }
                    self.buffers.ask_peer.notify_one();
                }
            }
        }
    }
}

// The codec owner must additionally validate the SPS and actual decode size.
// Here we enforce Annex B framing and independent entry at each IDR.
fn valid(f: &Frame) -> bool {
    let (w, h) = (f.width, f.height);
    if w == 0
        || h == 0
        || w % 2 != 0
        || h % 2 != 0
        || w.max(h) > 1920
        || w.min(h) > 1080
        || f.data.len() > MAX_AU
    {
        return false;
    }
    let mut rest = f.data.as_slice();
    let (mut sps, mut pps, mut picture) = (false, false, false);
    for _ in 0..256 {
        if rest.is_empty() {
            return picture;
        }
        let Some(nal) = rest
            .strip_prefix(&[0, 0, 0, 1])
            .or_else(|| rest.strip_prefix(&[0, 0, 1]))
        else {
            return false;
        };
        // Find the next prefix, skipping bytes which can't end one.
        let mut i = 2;
        while i < nal.len() {
            if nal[i] > 1 {
                i += 3;
                continue;
            }
            if nal[i] == 1 && nal[i - 1] == 0 && nal[i - 2] == 0 {
                break;
            }
            i += 1;
        }
        let end = if i < nal.len() { i - 2 } else { nal.len() };
        let end = if i < nal.len() && end > 0 && nal[end - 1] == 0 {
            end - 1
        } else {
            end
        };
        if end < 2 || nal[0] & 0x80 != 0 {
            return false;
        }
        match nal[0] & 31 {
            7 if !picture && end >= 5 => sps = true,
            8 if !picture && sps => pps = true,
            5 if f.keyframe && sps && pps => picture = true,
            1 if !f.keyframe => picture = true,
            6 | 9 | 12 => (),
            _ => return false,
        }
        rest = &nal[end..];
    }
    false
}

#[derive(Default)]
struct Decoder {
    last: Option<(u64, u16, u16)>,
    time: Option<u64>,
}

impl Decoder {
    // A gap breaks the reference chain. Never deliver dependent deltas.
    fn accept(&mut self, p: &Packet) -> bool {
        let f = &p.frame;
        if p.deadline <= Instant::now()
            || self.time.is_some_and(|t| t >= f.timestamp_us)
            || (!f.keyframe && self.last != Some((p.sequence.wrapping_sub(1), f.width, f.height)))
        {
            self.last = None;
            return false;
        }
        self.last = Some((p.sequence, f.width, f.height));
        self.time = Some(f.timestamp_us);
        true
    }
}

fn code(source: Source) -> u8 {
    match source {
        Source::Off => 0,
        Source::Live(Kind::Camera) => 1,
        Source::Live(Kind::Screen) => 2,
        Source::Paused(Kind::Camera) => 3,
        Source::Paused(Kind::Screen) => 4,
    }
}

async fn negotiate(conn: &Connection) -> Result<(SendStream, RecvStream)> {
    let (mut tx, mut rx) = match conn.side() {
        Side::Client => conn.open_bi().await,
        Side::Server => conn.accept_bi().await,
    }
    .map_err(|_| LOST)?;
    tx.set_priority(1).map_err(|_| LOST)?;
    tx.write_all(HELLO).await.map_err(|_| LOST)?;
    let mut hello = [0; HELLO.len()];
    rx.read_exact(&mut hello).await.map_err(|_| LOST)?;
    if hello != HELLO {
        return Err(BAD.into());
    }
    Ok((tx, rx))
}

async fn run(conn: &Connection, lanes: &[Lane]) -> Result<()> {
    let (tx, rx) = timeout(Duration::from_secs(3), negotiate(conn))
        .await
        .map_err(|_| LOST)??;
    conn.set_max_concurrent_uni_streams(IN_FLIGHT.into());
    let tx = tokio::sync::Mutex::new(tx);
    let rate = Mutex::new(Budget::new(lanes.len()));
    for lane in lanes {
        lane.peer.send_replace(Some(OFF));
    }
    tokio::select! {
        r = publish(conn, &tx, &lanes[0], &rate) => r,
        r = async { publish(conn, &tx, &lanes[1], &rate).await }, if lanes.len() > 1 => r,
        r = updates(rx, lanes) => r,
        r = receive(conn, lanes) => r,
    }
}

async fn publish(
    conn: &Connection,
    tx: &tokio::sync::Mutex<SendStream>,
    lane: &Lane,
    rate: &Mutex<Budget>,
) -> Result<()> {
    let tag = if lane.kind == Some(Kind::Screen) {
        SCREEN_BIT
    } else {
        0
    };
    tokio::select! {
        r = controls(tx, lane.local.clone(), &lane.io, tag) => r,
        r = transmit(conn, lane.local.clone(), &lane.io, tag, rate) => r,
    }
}

// The state stream supersedes intermediate source transitions. Requests for
// decoder refresh are coalesced, independent of frame delivery or backpressure.
async fn controls(
    tx: &tokio::sync::Mutex<SendStream>,
    mut local: watch::Receiver<State>,
    io: &Buffers,
    tag: u8,
) -> Result<()> {
    let mut next = Instant::now();
    loop {
        let mut msg = [0; 9];
        tokio::select! {
            biased;
            state = local.changed() => {
                state.map_err(|_| LOST)?;
                let s = *local.borrow_and_update();
                msg[0] = code(s.source);
                msg[1..].copy_from_slice(&s.epoch.to_be_bytes());
            }
            _ = async { sleep_until(next).await; io.ask_peer.notified().await } => {
                msg[0] = 5;
                next = Instant::now() + DELTA;
            }
        }
        msg[0] |= tag;
        timeout(IDR, async { tx.lock().await.write_all(&msg).await })
            .await
            .map_err(|_| LOST)?
            .map_err(|_| LOST)?;
    }
}

struct Budget {
    limit: usize,
    start: Instant,
    frames: usize,
    bytes: usize,
}
impl Budget {
    fn new(lanes: usize) -> Self {
        Self {
            // Allow two 60fps encoders plus short bursts. The byte ceiling,
            // stream credit and QUIC send window remain per connection.
            limit: if lanes > 1 { 150 } else { 90 },
            start: Instant::now(),
            frames: 0,
            bytes: 0,
        }
    }
    fn charge(&mut self, bytes: usize) -> Result<()> {
        if self.start.elapsed() >= Duration::from_secs(1) {
            self.start = Instant::now();
            self.frames = 0;
            self.bytes = 0;
        }
        self.bytes += bytes;
        self.frames += 1;
        if self.frames > self.limit || self.bytes > 4 * 1024 * 1024 {
            return Err(BAD.into());
        }
        Ok(())
    }
}

async fn updates(mut rx: RecvStream, lanes: &[Lane]) -> Result<()> {
    let mut rate = Budget::new(1);
    loop {
        let mut msg = [0; 9];
        rx.read_exact(&mut msg).await.map_err(|_| LOST)?;
        rate.charge(0)?;
        let epoch = u64::from_be_bytes(msg[1..].try_into().unwrap());
        let lane = lanes.get((msg[0] >> 7) as usize).ok_or(BAD)?;
        let source = match msg[0] & !SCREEN_BIT {
            0 => Source::Off,
            1 => Source::Live(Kind::Camera),
            2 => Source::Live(Kind::Screen),
            3 => Source::Paused(Kind::Camera),
            4 => Source::Paused(Kind::Screen),
            5 if epoch == 0 => {
                lane.io.force_encoder.notify_one();
                continue;
            }
            _ => return Err(BAD.into()),
        };
        if !permits(lane.kind, source) || lane.peer.borrow().is_some_and(|s| epoch <= s.epoch) {
            return Err(BAD.into());
        }
        lane.peer.send_replace(Some(State { epoch, source }));
    }
}

const HEADER: usize = 33;

fn header(p: &Packet) -> [u8; HEADER] {
    let f = &p.frame;
    let mut h = [0; HEADER];
    h[..8].copy_from_slice(&p.epoch.to_be_bytes());
    h[8..16].copy_from_slice(&p.sequence.to_be_bytes());
    h[16..24].copy_from_slice(&f.timestamp_us.to_be_bytes());
    h[24..26].copy_from_slice(&f.width.to_be_bytes());
    h[26..28].copy_from_slice(&f.height.to_be_bytes());
    h[28] = u8::from(f.keyframe);
    h[29..].copy_from_slice(&(f.data.len() as u32).to_be_bytes());
    h
}

// Cancelled writes must RESET_STREAM. Plain Drop would finish and keep
// retransmitting an expired picture. Keep ACK waits out of the encoder path.
struct Writing(SendStream);
impl Drop for Writing {
    fn drop(&mut self) {
        let _ = self.0.reset(1u32.into());
    }
}

async fn write(conn: &Connection, p: &Packet, tag: u8) -> Result<Writing> {
    let mut stream = Writing(conn.open_uni().await.map_err(|_| LOST)?);
    let tx = &mut stream.0;
    tx.set_priority(if p.frame.keyframe { -1 } else { -2 })
        .map_err(|_| LOST)?;
    let mut h = header(p);
    h[28] |= tag;
    tx.write_all(&h).await.map_err(|_| LOST)?;
    // Let the audio producer and cancellation run during IDR bursts even
    // when a local socket never exhausts its send window.
    for chunk in p.frame.data.chunks(16 * 1024) {
        tx.write_all(chunk).await.map_err(|_| LOST)?;
        tokio::task::yield_now().await;
    }
    tx.finish().map_err(|_| LOST)?;
    Ok(stream)
}

async fn transmit(
    conn: &Connection,
    mut local: watch::Receiver<State>,
    io: &Buffers,
    tag: u8,
    rate: &Mutex<Budget>,
) -> Result<()> {
    let mut pending = JoinSet::new();
    let mut encoder = Decoder::default();
    loop {
        tokio::select! {
            biased;
            r = local.changed() => {
                r.map_err(|_| LOST)?;
                pending.abort_all();
                encoder = Decoder::default();
            }
            Some(result) = pending.join_next(), if !pending.is_empty() => {
                if matches!(result, Ok(false)) { io.force_encoder.notify_one(); }
            }
            p = io.outgoing.next(), if pending.len() < IN_FLIGHT as usize => {
                if p.epoch != local.borrow().epoch { continue; }
                if !encoder.accept(&p) || rate.lock().unwrap().charge(p.frame.data.len()).is_err() {
                    encoder.last = None;
                    io.force_encoder.notify_one();
                    continue;
                }
                let result = tokio::select! {
                    biased;
                    r = local.changed() => {
                        r.map_err(|_| LOST)?;
                        pending.abort_all();
                        encoder = Decoder::default();
                        continue;
                    }
                    r = timeout_at(p.deadline, write(conn, &p, tag)) => r,
                };
                if let Ok(Ok(stream)) = result {
                    let deadline = p.deadline + ACK_GRACE;
                    pending.spawn(async move {
                        let ack = timeout_at(deadline, stream.0.stopped()).await;
                        drop(stream);
                        matches!(ack, Ok(Ok(None)))
                    });
                } else {
                    encoder.last = None;
                    io.force_encoder.notify_one();
                }
            }
        }
    }
}

async fn read(
    rx: &mut RecvStream,
    h: &[u8; HEADER],
    peer: &mut watch::Receiver<Option<State>>,
    rate: &mut Budget,
    start: Instant,
) -> Result<Option<Packet>> {
    let epoch = u64::from_be_bytes(h[..8].try_into().unwrap());
    let sequence = u64::from_be_bytes(h[8..16].try_into().unwrap());
    let keyframe = match h[28] & !SCREEN_BIT {
        0 => false,
        1 => true,
        _ => return Err(BAD.into()),
    };
    let len = u32::from_be_bytes(h[29..].try_into().unwrap()) as usize;
    if epoch == 0 || sequence == 0 || !(1..=MAX_AU).contains(&len) {
        return Err(BAD.into());
    }
    rate.charge(len)?;
    let deadline = start + if keyframe { IDR } else { DELTA };
    timeout_at(deadline, async {
        // Source updates have higher priority but travel independently.
        let s = peer
            .wait_for(|v| v.is_some_and(|s| s.epoch >= epoch))
            .await
            .map_err(|_| LOST)?
            .unwrap();
        if s.epoch != epoch {
            return Ok(None);
        }
        let Source::Live(kind) = s.source else {
            return Err(BAD.into());
        };
        let mut data = vec![0; len];
        rx.read_exact(&mut data).await.map_err(|_| LOST)?;
        if rx.read(&mut [0]).await.map_err(|_| LOST)?.is_some() {
            return Err(BAD.into());
        }
        let frame = Frame {
            kind,
            data,
            keyframe,
            timestamp_us: u64::from_be_bytes(h[16..24].try_into().unwrap()),
            width: u16::from_be_bytes(h[24..26].try_into().unwrap()),
            height: u16::from_be_bytes(h[26..28].try_into().unwrap()),
        };
        if !valid(&frame) {
            return Err(BAD.into());
        }
        Ok(Some(Packet {
            sequence,
            epoch,
            deadline,
            frame,
        }))
    })
    .await
    .map_err(|_| LOST)?
}

async fn receive(conn: &Connection, lanes: &[Lane]) -> Result<()> {
    let mut rate = Budget::new(lanes.len());
    let mut streams = Budget::new(lanes.len());
    let mut seq = [0; 2];
    loop {
        let mut rx = conn.accept_uni().await.map_err(|_| LOST)?;
        streams.charge(0)?;
        let start = Instant::now();
        let mut h = [0; HEADER];
        if !matches!(timeout(IDR, rx.read_exact(&mut h)).await, Ok(Ok(_))) {
            // A reset before the tag reaches us could belong to either lane.
            let _ = rx.stop(1u32.into());
            for lane in lanes {
                lane.io.ask_peer.notify_one();
            }
            continue;
        }
        let idx = (h[28] >> 7) as usize;
        let lane = lanes.get(idx).ok_or(BAD)?;
        let mut peer = lane.peer.subscribe();
        match read(&mut rx, &h, &mut peer, &mut rate, start).await {
            Ok(Some(p)) => {
                if p.sequence <= seq[idx] {
                    return Err(BAD.into());
                }
                seq[idx] = p.sequence;
                lane.io.incoming.push(p);
            }
            Ok(None) => (),
            Err(e) if e.kind() == BAD => return Err(e),
            _ => {
                let _ = rx.stop(1u32.into());
                lane.io.ask_peer.notify_one();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::sleep;

    const ID: &str = "123456781234423481230123456789ab";

    async fn pair(life: Duration) -> Result<(VoiceSession, VoiceSession)> {
        pair_with(life, None).await
    }

    async fn pair_with(
        life: Duration,
        legacy: Option<Role>,
    ) -> Result<(VoiceSession, VoiceSession)> {
        let mut a = VoiceEndpoint::bind_video_loopback(ID, 1, life).await?;
        let b = VoiceEndpoint::bind_video_loopback(ID, 1, life).await?;
        // Force only the legacy peer's handshake to advertise /1. Both
        // endpoints retain the original video transport configuration.
        match legacy {
            Some(Role::Answerer) => b.endpoint.set_alpns(vec![ALPN.to_vec()]),
            Some(Role::Caller) => a.visual = false,
            None => (),
        }
        let (left, right) = (a.addr(), b.addr());
        let (mut a, b) = tokio::try_join!(
            a.connect(Role::Caller, right.id, right),
            b.connect(Role::Answerer, left.id, left)
        )?;
        a.endpoint.visual = true;
        Ok((a, b))
    }

    async fn tracks(a: &VoiceSession, b: &VoiceSession) -> Result<(VideoTrack, VideoTrack)> {
        let mut sender = a.start_video()?;
        let mut receiver = b.start_video()?;
        assert_eq!(event(&mut sender).await?, Event::Ready);
        assert_eq!(event(&mut receiver).await?, Event::Ready);
        assert!(a.start_video().is_err());
        Ok((sender, receiver))
    }

    async fn event(track: &mut VideoTrack) -> Result<Event> {
        timeout(Duration::from_secs(2), track.recv()).await.unwrap()
    }

    // Synthetic Annex B envelopes. No codec or capture hardware involved.
    fn au(kind: Kind, timestamp_us: u64, keyframe: bool, size: usize) -> Frame {
        let mut data = if keyframe {
            vec![
                0, 0, 0, 1, 0x67, 100, 0, 40, 255, 0, 0, 0, 1, 0x68, 23, 0, 0, 1, 0x65, 45,
            ]
        } else {
            vec![0, 0, 1, 0x41, 45]
        };
        data.resize(size, 0xad);
        let (width, height) = if kind == Kind::Camera {
            (1280, 720)
        } else {
            (1920, 1080)
        };
        Frame {
            kind,
            width,
            height,
            timestamp_us,
            keyframe,
            data,
        }
    }

    #[tokio::test]
    async fn one_camera_burst_can_be_sent_before_the_first_frame_is_complete() -> Result<()> {
        let (a, b) = pair(SETUP).await?;
        let (left, mut right) = tracks(&a, &b).await?;
        left.set_source(Source::Live(Kind::Camera))?;
        assert_eq!(
            event(&mut right).await?,
            Event::Source(Source::Live(Kind::Camera))
        );

        // Hold the first body as if its datagrams were delayed in flight.
        // No credit for that stream can be returned until it is consumed.
        let mut frames = Vec::new();
        for sequence in 1..=4 {
            let p = Packet {
                sequence,
                epoch: 1,
                deadline: Instant::now() + IDR,
                frame: au(Kind::Camera, sequence, sequence == 1, 8192),
            };
            let mut stream = timeout(DELTA, a.connection.open_uni())
                .await
                .unwrap()
                .unwrap();
            stream.write_all(&header(&p)).await.unwrap();
            frames.push((stream, p.frame));
        }
        for (mut stream, frame) in frames {
            stream.write_all(&frame.data).await.unwrap();
            stream.finish().unwrap();
            assert_eq!(event(&mut right).await?, Event::Frame(frame));
        }
        Ok(())
    }

    #[tokio::test]
    async fn visual_handshake_survives_a_faster_direct_path_on_the_same_connection() -> Result<()> {
        use tokio::net::UdpSocket;
        let a = VoiceEndpoint::bind_video_loopback(ID, 1, SETUP).await?;
        let b = VoiceEndpoint::bind_video_loopback(ID, 1, SETUP).await?;
        let left = *a.addr().ip_addrs().next().unwrap();
        let right = *b.addr().ip_addrs().next().unwrap();
        let proxy = Arc::new(UdpSocket::bind("127.0.0.1:0").await?);
        let start = proxy.local_addr()?;
        let toward_a = EndpointAddr::new(a.addr().id).with_ip_addr(start);
        let toward_b = EndpointAddr::new(b.addr().id).with_ip_addr(start);
        // Start on a slow local path. Once authenticated, Iroh can discover
        // the peers' faster loopback addresses on the same QUIC connection.
        let pump = tokio::spawn(async move {
            let mut buffer = [0u8; 65535];
            while let Ok((n, peer)) = proxy.recv_from(&mut buffer).await {
                let dest = if peer == left {
                    right
                } else if peer == right {
                    left
                } else {
                    continue;
                };
                let data = buffer[..n].to_vec();
                let socket = proxy.clone();
                tokio::spawn(async move {
                    sleep(Duration::from_millis(40)).await;
                    let _ = socket.send_to(&data, dest).await;
                });
            }
        });
        let connect = |endpoint: VoiceEndpoint, role, peer: EndpointAddr| async move {
            let session = endpoint.connect(role, peer.id, peer).await?;
            let mut track = session.start_video()?;
            assert_eq!(event(&mut track).await?, Event::Ready);
            Ok::<_, std::io::Error>((session, track))
        };
        let ((a, left_track), (_b, mut right_track)) = tokio::try_join!(
            connect(a, Role::Caller, toward_b),
            connect(b, Role::Answerer, toward_a),
        )?;
        timeout(Duration::from_secs(3), async {
            while !a
                .connection
                .paths()
                .iter()
                .any(|p| p.is_selected() && p.remote_addr() == &TransportAddr::Ip(right))
            {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        pump.abort();
        left_track.set_source(Source::Live(Kind::Camera))?;
        left_track.send(au(Kind::Camera, 1, true, 8192))?;
        assert_eq!(
            event(&mut right_track).await?,
            Event::Source(Source::Live(Kind::Camera))
        );
        assert_eq!(
            event(&mut right_track).await?,
            Event::Frame(au(Kind::Camera, 1, true, 8192))
        );
        Ok(())
    }

    async fn audio(a: &VoiceSession, b: &VoiceSession) -> Result<()> {
        let mut samples = Vec::new();
        let base = Instant::now();
        for i in 0..50 {
            sleep_until(base + Duration::from_millis(i * 20)).await;
            let start = Instant::now();
            let buf = [i as u8; 192];
            a.send(&buf)?;
            b.send(&b.recv().await?)?;
            assert_eq!(a.recv().await?, buf);
            samples.push(start.elapsed());
        }
        samples.sort_unstable();
        eprintln!(
            "50 voice RTTs p50 {:?}, p95 {:?}, worst {:?}",
            samples[24], samples[47], samples[49]
        );
        assert!(samples[47] < Duration::from_millis(80));
        Ok(())
    }

    #[tokio::test]
    async fn full_bursts_in_both_directions_alongside_voice() -> Result<()> {
        let (a, b) = pair_with(SETUP, Some(Role::Caller)).await?;
        let (mut left, mut right) = tracks(&a, &b).await?;
        assert!(left.take_screen().is_none() && right.take_screen().is_none());
        let visuals = async {
            let start = Instant::now();
            for (track, kind) in [(&left, Kind::Camera), (&right, Kind::Screen)] {
                track.set_source(Source::Live(kind))?;
                assert!(track.send(au(kind, 0, true, MAX_AU + 1)).is_err());
                track.send(au(kind, 1, true, MAX_AU))?;
            }
            assert_eq!(
                event(&mut left).await?,
                Event::Source(Source::Live(Kind::Screen))
            );
            assert_eq!(
                event(&mut right).await?,
                Event::Source(Source::Live(Kind::Camera))
            );
            assert_eq!(
                event(&mut left).await?,
                Event::Frame(au(Kind::Screen, 1, true, MAX_AU))
            );
            assert_eq!(
                event(&mut right).await?,
                Event::Frame(au(Kind::Camera, 1, true, MAX_AU))
            );
            eprintln!("two simultaneous 512KiB frames {:?}", start.elapsed());
            let begin = Instant::now();
            for i in 2..27 {
                sleep_until(begin + Duration::from_millis((i - 2) * 33)).await;
                left.send(au(Kind::Camera, i, false, 8192))?;
                right.send(au(Kind::Screen, i, false, 16384))?;
                assert_eq!(
                    event(&mut left).await?,
                    Event::Frame(au(Kind::Screen, i, false, 16384))
                );
                assert_eq!(
                    event(&mut right).await?,
                    Event::Frame(au(Kind::Camera, i, false, 8192))
                );
            }
            Ok::<_, std::io::Error>(())
        };
        timeout(Duration::from_secs(4), async {
            tokio::try_join!(audio(&a, &b), visuals)
        })
        .await
        .unwrap()?;
        Ok(())
    }

    #[tokio::test]
    async fn reset_stall_burst_and_source_change_recover_at_idr() -> Result<()> {
        let (a, b) = pair_with(SETUP, Some(Role::Answerer)).await?;
        let (mut left, mut right) = tracks(&a, &b).await?;
        assert!(left.take_screen().is_none() && right.take_screen().is_none());
        let sender = left.sender();
        let live = Source::Live(Kind::Camera);
        sender.set_source(live)?;
        assert_eq!(event(&mut right).await?, Event::Source(live));
        sender.send(au(Kind::Camera, 1, true, 37))?;
        assert_eq!(
            event(&mut right).await?,
            Event::Frame(au(Kind::Camera, 1, true, 37))
        );
        // Force one lost access unit and one receive deadline on real QUIC streams.
        for reset in [true, false] {
            let mut incomplete = a.connection.open_uni().await.unwrap();
            incomplete.write_all(&[1; 8]).await.unwrap();
            sleep(Duration::from_millis(10)).await;
            if reset {
                incomplete.reset(1u32.into()).unwrap();
            }
            assert_eq!(event(&mut left).await?, Event::KeyframeRequested);
        }
        // Encoder callbacks can arrive together and the consumer can sleep
        // through several deliveries. Each dependent frame needs its parent.
        for i in 2..=5 {
            sender.send(au(Kind::Camera, i, i == 2, 8192))?;
        }
        for i in 2..=5 {
            assert_eq!(
                event(&mut right).await?,
                Event::Frame(au(Kind::Camera, i, i == 2, 8192))
            );
        }
        // Overrun the burst limit without yielding. Never emit a broken chain.
        for i in 6..=10 {
            sender.send(au(Kind::Camera, i, false, 30))?;
        }
        assert_eq!(event(&mut left).await?, Event::KeyframeRequested);
        sender.send(au(Kind::Camera, 11, true, 63))?;
        assert_eq!(
            event(&mut right).await?,
            Event::Frame(au(Kind::Camera, 11, true, 63))
        );
        for source in [
            Source::Paused(Kind::Camera),
            live,
            Source::Live(Kind::Screen),
            Source::Off,
        ] {
            sender.set_source(source)?;
            assert_eq!(event(&mut right).await?, Event::Source(source));
        }
        assert!(sender.send(au(Kind::Camera, 5, true, 37)).is_err());
        drop(left);
        assert!(sender.set_source(live).is_err());
        assert!(event(&mut right).await.is_err());
        a.send(b"still talking")?;
        assert_eq!(b.recv().await?, b"still talking");
        Ok(())
    }

    #[tokio::test]
    async fn simultaneous_duplex_tracks_keep_independent_epochs_and_voice() -> Result<()> {
        use Kind::{Camera, Screen};
        let (a, b) = pair(SETUP).await?;
        let (mut ac, mut bc) = tracks(&a, &b).await?;
        let mut ascreen = ac.take_screen().unwrap();
        let mut bscreen = bc.take_screen().unwrap();
        assert!(ac.take_screen().is_none());
        for screen in [&mut ascreen, &mut bscreen] {
            assert_eq!(event(screen).await?, Event::Ready);
            assert!(screen.set_source(Source::Live(Camera)).is_err());
        }
        assert!(ac.set_source(Source::Live(Screen)).is_err());
        for (track, kind) in [
            (&ac, Camera),
            (&bc, Camera),
            (&ascreen, Screen),
            (&bscreen, Screen),
        ] {
            track.set_source(Source::Live(kind))?;
        }
        for (track, kind) in [
            (&mut ac, Camera),
            (&mut bc, Camera),
            (&mut ascreen, Screen),
            (&mut bscreen, Screen),
        ] {
            assert_eq!(event(track).await?, Event::Source(Source::Live(kind)));
        }
        let pictures = async {
            // The sequence, timestamp and epoch overlap on both tracks.
            // Distinct byte counts prove each picture reaches its own sink.
            let begin = Instant::now();
            for i in 1..=60 {
                sleep_until(begin + Duration::from_micros((i - 1) * 16667)).await;
                // Together the two initial IDRs exceed the shared flow window.
                let extra = if i == 1 { MAX_AU - 5120 } else { 0 };
                ac.send(au(Camera, i, i == 1, extra + 2048))?;
                bc.send(au(Camera, i, i == 1, extra + 3072))?;
                ascreen.send(au(Screen, i, i == 1, extra + 4096))?;
                bscreen.send(au(Screen, i, i == 1, extra + 5120))?;
                for (track, kind, len) in [
                    (&mut ac, Camera, 3072),
                    (&mut bc, Camera, 2048),
                    (&mut ascreen, Screen, 5120),
                    (&mut bscreen, Screen, 4096),
                ] {
                    assert!(
                        event(track).await? == Event::Frame(au(kind, i, i == 1, extra + len)),
                        "missing {kind:?} frame {i}"
                    );
                }
            }
            Ok::<_, std::io::Error>(())
        };
        tokio::try_join!(audio(&a, &b), pictures)?;

        // Stop sharing while a dependent camera picture is in flight.
        ascreen.set_source(Source::Off)?;
        assert!(ascreen.send(au(Screen, 61, true, 64)).is_err());
        ac.send(au(Camera, 61, false, 64))?;
        assert_eq!(event(&mut bscreen).await?, Event::Source(Source::Off));
        assert_eq!(
            event(&mut bc).await?,
            Event::Frame(au(Camera, 61, false, 64))
        );

        // The other direction can stop camera and request a screen refresh.
        bc.set_source(Source::Off)?;
        assert_eq!(event(&mut ac).await?, Event::Source(Source::Off));
        ascreen.request_keyframe()?;
        assert_eq!(event(&mut bscreen).await?, Event::KeyframeRequested);
        bscreen.send(au(Screen, 61, true, 64))?;
        assert_eq!(
            event(&mut ascreen).await?,
            Event::Frame(au(Screen, 61, true, 64))
        );

        let held = ac.sender();
        drop(ascreen);
        assert!(held.send(au(Camera, 62, true, 64)).is_err());
        assert!(event(&mut bscreen).await.is_err());
        assert!(event(&mut bc).await.is_err());
        a.send(b"voice only")?;
        assert_eq!(b.recv().await?, b"voice only");
        Ok(())
    }

    #[tokio::test]
    async fn invalid_track_control_closes_only_video() -> Result<()> {
        for (legacy, code) in [
            // /1 never accepts the second lane, even for a valid Live(Screen).
            (Some(Role::Answerer), SCREEN_BIT | 2),
            // /2 never accepts camera on the screen lane or vice versa.
            (None, SCREEN_BIT | 1),
            (None, 2),
        ] {
            let (a, b) = pair_with(SETUP, legacy).await?;
            let mut primary = b.start_video()?;
            let mut screen = primary.take_screen();
            let (mut tx, _rx) = negotiate(&a.connection).await?;
            assert_eq!(event(&mut primary).await?, Event::Ready);
            tx.write_all(&[code, 0, 0, 0, 0, 0, 0, 0, 1]).await.unwrap();
            assert!(event(&mut primary).await.is_err());
            if let Some(track) = &mut screen {
                assert!(event(track).await.is_err());
            }
            b.send(b"voice")?;
            assert_eq!(a.recv().await?, b"voice");
        }
        Ok(())
    }

    #[tokio::test]
    async fn truncated_idr_and_oversize_header_never_reach_decoder() -> Result<()> {
        let (a, b) = pair(SETUP).await?;
        let (left, mut right) = tracks(&a, &b).await?;
        let live = Source::Live(Kind::Camera);
        left.set_source(live)?;
        assert_eq!(event(&mut right).await?, Event::Source(live));
        let mut f = au(Kind::Camera, 1, true, 63);
        f.data.drain(..15);
        assert!(left.send(f).is_err());
        let mut f = au(Kind::Camera, 1, true, 63);
        f.height = 2160;
        assert!(left.send(f).is_err());
        let mut h = header(&Packet {
            epoch: 1,
            sequence: 1,
            deadline: Instant::now() + IDR,
            frame: au(Kind::Camera, 1, true, 63),
        });
        h[29..].copy_from_slice(&u32::MAX.to_be_bytes());
        let mut bad = a.connection.open_uni().await.unwrap();
        bad.write_all(&h).await.unwrap();
        bad.finish().unwrap();
        assert!(event(&mut right).await.is_err());
        b.send(b"audio")?;
        assert_eq!(a.recv().await?, b"audio");
        Ok(())
    }

    #[tokio::test]
    async fn legacy_no_probe_and_expiry() -> Result<()> {
        let a = VoiceEndpoint::bind_loopback(ID, 1, SETUP).await?;
        let b = VoiceEndpoint::bind_video_loopback(ID, 1, SETUP).await?;
        let (left, right) = (a.addr(), b.addr());
        let (a, b) = tokio::try_join!(
            a.connect(Role::Caller, right.id, right),
            b.connect(Role::Answerer, left.id, left)
        )?;
        assert!(a.start_video().is_err());
        assert!(
            timeout(Duration::from_millis(50), b.connection.accept_bi())
                .await
                .is_err()
        );
        // A non-participating peer cannot cause the audio path to hang.
        let _waiting = b.start_video()?;
        b.send(b"voice first")?;
        assert_eq!(a.recv().await?, b"voice first");
        let (a, b) = pair(Duration::from_millis(450)).await?;
        let (mut left, _right) = tracks(&a, &b).await?;
        assert!(
            timeout(Duration::from_secs(1), left.recv())
                .await
                .unwrap()
                .is_err()
        );
        assert!(left.set_source(Source::Live(Kind::Screen)).is_err());
        Ok(())
    }
}
