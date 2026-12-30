//! One mono Opus packet per QUIC datagram. The big-endian u32 timestamp is
//! the sample index at 48 kHz. A generation expires before it can wrap.
use super::{Call, routes::Routes};
use crossbeam_queue::ArrayQueue;
use opus::{Application, Bitrate, Channels, Decoder, Encoder};
use pepper_relays::voice::{MAX_FRAME, VoiceSession};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
    time::{Duration, Instant},
};
use tokio::time::{MissedTickBehavior, interval};

mod adapt;

pub(super) const SAMPLES: usize = 960;
pub(super) type Frame = [i16; SAMPLES];
const STEP: u32 = SAMPLES as u32;
const PERIOD: Duration = Duration::from_millis(20);
const FRESH: Duration = Duration::from_millis(60);
const SILENCE: Frame = [0; SAMPLES];

pub(super) struct Audio {
    // Only group legs start pending. Process their silent heartbeat for
    // liveness without retaining any pre-admission audio for the decoder.
    pub(super) pending: AtomicBool,
    // Odd generations are muted. Changing state invalidates even a capture
    // which raced a mute/unmute pair while the worker was busy.
    generation: AtomicU64,
    input: ArrayQueue<(Instant, u64, Frame)>,
    output: ArrayQueue<(Instant, Frame)>,
}

impl Audio {
    pub(super) fn new() -> Self {
        Self {
            pending: AtomicBool::new(false),
            generation: AtomicU64::new(0),
            input: ArrayQueue::new(2),
            output: ArrayQueue::new(2),
        }
    }

    pub(super) fn mute(&self, muted: bool) {
        let _ = self.generation.try_update(SeqCst, SeqCst, |n| {
            ((n & 1 == 1) != muted).then_some(n.wrapping_add(1))
        });
    }

    pub(super) fn capture(&self, input: &Frame) {
        let generation = self.generation.load(SeqCst);
        if generation & 1 == 0 {
            self.input.force_push((Instant::now(), generation, *input));
        }
    }

    fn update_liveness(&self, alive: &AtomicBool, idle: Duration) {
        let live = idle < Duration::from_secs(2);
        if live && !alive.load(SeqCst) {
            // While disconnected the consumer stops but the codec keeps ticking.
            // Discard that backlog before reopening playout. At equal producer
            // and consumer rates even one retained frame adds 20 ms indefinitely.
            for _ in 0..self.output.capacity() {
                self.output.pop();
            }
        }
        alive.store(live, SeqCst);
    }

    pub(super) fn playout(&self) -> Option<Frame> {
        // Skip expired PCM, but bound the work even if a producer refills
        // the queue while the audio callback is running.
        for _ in 0..self.output.capacity() {
            let (at, samples) = self.output.pop()?;
            if at.elapsed() < FRESH {
                return Some(samples);
            }
        }
        None
    }

    fn next_input(&self, generation: u64) -> Frame {
        for _ in 0..self.input.capacity() {
            if self.generation.load(SeqCst) != generation {
                break;
            }
            let Some((at, epoch, samples)) = self.input.pop() else {
                break;
            };
            if epoch == generation && at.elapsed() < FRESH {
                return samples;
            }
        }
        SILENCE
    }
}

// A single packet of reorder headroom, capped at six queued packets. Never
// attempt to fill a long outage by playing every missing slot in sequence.
#[derive(Default)]
struct Jitter {
    queue: BTreeMap<u32, Vec<u8>>,
    next: Option<u32>,
    last_played: Option<u32>,
    latest: Option<(u32, Instant)>,
    primed: bool,
    losses: u8,
    late: bool,
}

impl Jitter {
    fn discard_backlog(&mut self) {
        // A late packet cannot resurrect a frame from the retired route.
        self.last_played = self.latest.map(|(stamp, _)| stamp);
        self.next = None;
        self.late = false;
        self.queue.clear();
        self.primed = false;
        self.losses = 0;
    }

    fn insert(&mut self, packet: Vec<u8>) -> bool {
        if packet.len() <= 4
            || !matches!(
                opus::packet::get_nb_samples(&packet[4..], 48_000),
                Ok(SAMPLES)
            )
        {
            return false;
        }
        let stamp = u32::from_be_bytes(packet[..4].try_into().unwrap());
        if !stamp.is_multiple_of(STEP)
            || stamp > STEP * 50 * 12 * 3600
            || self.last_played.is_some_and(|last| stamp <= last)
            || self.queue.contains_key(&stamp)
        {
            return false;
        }
        if self.next.is_some_and(|next| stamp < next) {
            // A newly arriving, already concealed packet may mean the
            // sender is now behind playout. Do not play it a second time.
            if self.losses == 1 && self.latest.is_some_and(|(latest, _)| stamp > latest) {
                self.late = true;
            }
            return false;
        }
        let now = Instant::now();
        if let Some((latest, at)) = self.latest {
            // After a long outage, datagrams buffered in a transport may still
            // be newer than the last played stamp but seconds behind live audio.
            // Both senders advance the sample clock while reconnecting.
            let gap = now.duration_since(at);
            if gap >= Duration::from_secs(2)
                && u128::from(stamp.saturating_sub(latest) / STEP) + 6
                    < gap.as_millis() / PERIOD.as_millis()
            {
                return false;
            }
        }
        if self.latest.is_none_or(|(latest, _)| stamp > latest) {
            self.latest = Some((stamp, now));
        }
        if self.next.is_none_or(|next| stamp >= next + 6 * STEP) {
            // Preserve one consecutive predecessor if a burst crosses the
            // queue limit. It already supplies the normal reorder headroom.
            self.queue.retain(|&t, _| t + STEP == stamp);
            self.next = Some(self.queue.keys().next().copied().unwrap_or(stamp));
            self.primed = false;
        }
        self.queue.insert(stamp, packet);
        true
    }

    fn tick(&mut self, decoder: &mut Decoder) -> Frame {
        let Some(mut stamp) = self.next else {
            return SILENCE;
        };
        if !self.primed {
            self.primed = true;
            self.losses = 0;
            self.late = false;
            let _ = decoder.reset_state();
            // After an underflow a whole burst can arrive before this tick.
            // Resume at the latest consecutive pair instead of re-priming
            // with silence and carrying the entire outage as playout delay.
            let Some((&newest, _)) = self.queue.last_key_value() else {
                return SILENCE;
            };
            if self.last_played.is_none() || newest == stamp {
                return SILENCE;
            }
            self.queue.retain(|&t, _| t + STEP >= newest);
            if self.queue.len() == 1 {
                self.next = Some(newest);
                return SILENCE;
            }
            stamp = newest - STEP;
        }
        // Extend playout only while the queue is still empty after a
        // missed deadline. Reordering and true loss keep normal cadence.
        if !std::mem::take(&mut self.late) || !self.queue.is_empty() {
            self.next = Some(stamp + STEP);
        }
        let packet = self.queue.remove(&stamp);
        let mut frame = SILENCE;
        if let Some(bytes) = packet
            && matches!(decoder.decode(&bytes[4..], &mut frame, false), Ok(SAMPLES))
        {
            self.losses = 0;
            self.last_played = Some(stamp);
            return frame;
        }
        self.losses = self.losses.saturating_add(1);
        // A following packet can also carry the missing frame. Borrow it
        // without advancing its own playout. Opus uses PLC if FEC is absent.
        let repair = self.queue.get(&(stamp + STEP)).map(|v| &v[4..]);
        if self.losses <= 3 || (self.losses == 4 && repair.is_some()) {
            let bytes = repair.unwrap_or_default();
            if matches!(
                decoder.decode(bytes, &mut frame, repair.is_some()),
                Ok(SAMPLES)
            ) {
                return frame;
            }
        }
        if self.queue.is_empty() {
            self.next = None;
        }
        SILENCE
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Continuity {
    capture: u64,
    route: (usize, u64),
    stamp: u32,
}

pub(super) struct Codec {
    expected: Option<Continuity>,
    encoder: Encoder,
    adapt: adapt::Adapt,
    bitrate: i32,
    decoder: Decoder,
}

impl Codec {
    fn new_encoder() -> opus::Result<Encoder> {
        let mut encoder = Encoder::new(48_000, Channels::Mono, Application::Voip)?;
        encoder.set_bitrate(Bitrate::Bits(adapt::NORMAL))?;
        encoder.set_complexity(5)?;
        // A 5% hint can leave the encoder with no recoverable speech
        // at the start of a syllable.
        encoder.set_inband_fec(true)?;
        encoder.set_packet_loss_perc(10)?;
        Ok(encoder)
    }

    pub(super) fn new() -> opus::Result<Self> {
        Ok(Self {
            expected: None,
            encoder: Self::new_encoder()?,
            adapt: adapt::Adapt::default(),
            bitrate: adapt::NORMAL,
            decoder: Decoder::new(48_000, Channels::Mono)?,
        })
    }

    fn set_rate(&mut self, bitrate: i32) {
        if self.bitrate != bitrate && self.encoder.set_bitrate(Bitrate::Bits(bitrate)).is_ok() {
            self.bitrate = bitrate;
        }
    }

    fn encode(&mut self, context: Continuity, input: &Frame, tx: &mut [u8]) -> opus::Result<usize> {
        // A packet may include the preceding audio as well as lookahead.
        // Never carry either over a mute, path change or skipped timestamp.
        // A seamless switch keeps this tick's fresh capture and peer clock.
        if self.expected.is_some_and(|next| next != context) {
            // OPUS_RESET_STATE can keep prior mode decisions. Use a fresh
            // encoder so even redundant data matches a new stream exactly.
            self.encoder = Self::new_encoder()?;
            self.adapt = adapt::Adapt::default();
            self.bitrate = adapt::NORMAL;
        }
        self.expected = Some(Continuity {
            stamp: context.stamp + STEP,
            ..context
        });
        tx[..4].copy_from_slice(&context.stamp.to_be_bytes());
        self.encoder.encode(input, &mut tx[4..]).map(|n| n + 4)
    }

    pub(super) async fn run(
        mut self,
        call: &Call,
        direct: impl Future<Output = std::io::Result<VoiceSession>>,
        ready: tokio::sync::oneshot::Sender<()>,
    ) {
        let mut ready = Some(ready);
        let mut routes = Routes::new();
        let mut direct = Some(Box::pin(direct));
        let mut active = false;
        let audio = &call.audio;
        let mut jitter = Jitter::default();
        let mut interval = interval(PERIOD);
        interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let mut tx = [0u8; MAX_FRAME];
        let mut stamp = 0u32;
        let mut last_tick = Instant::now();
        let mut last_rx = last_tick;
        loop {
            tokio::select! {
                biased;
                _ = call.cancel.cancelled() => break,
                result = async { direct.as_mut().unwrap().await }, if direct.is_some() => {
                    direct = None;
                    if matches!(&result, Err(e) if matches!(e.kind(),
                        std::io::ErrorKind::InvalidInput | std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::InvalidData))
                    {
                        break;
                    }
                    routes.direct(result);
                }
                _ = interval.tick() => {
                    let now = Instant::now();
                    if now >= call.expires || call.ring.as_ref().is_some_and(|gate| !gate.valid()) || !routes.refresh(call, now, ready.is_none()) { break; }
                    // A replacement may win while generation one is dialing.
                    // Drop that future now so it can never reclaim the path.
                    if direct.is_some() && call.retry.initial_done.load(SeqCst) {
                        direct = None;
                    }
                    let route = routes.selected_epoch();
                    let connected = route.is_some();
                    if ready.is_some() {
                        if !connected { continue; }
                        last_rx = now;
                        last_tick = now;
                        call.alive.store(true, SeqCst);
                        call.retry.started.store(true,SeqCst);
                        if ready.take().unwrap().send(()).is_err() { break; }
                    }
                    let idle = now.duration_since(last_rx);
                    if idle >= Duration::from_secs(30) { break; }
                    let live = connected && idle < Duration::from_secs(2);
                    if active && !live {
                        call.alive.store(false, SeqCst);
                        // Invalidate any capture racing the route loss, preserving mute.
                        audio.generation.fetch_add(2, SeqCst);
                        for _ in 0..audio.input.capacity() { audio.input.pop(); }
                        jitter.discard_backlog();
                    }
                    routes.video(call, live, jitter.losses > 0 || now.duration_since(last_tick) >= FRESH);
                    active = live;
                    if connected {
                        audio.update_liveness(&call.alive, idle);
                        if !live && routes.selected()==Some(0) { call.retry.up.store(false,SeqCst); }
                    }
                    if now.duration_since(last_tick) >= FRESH {
                        jitter.discard_backlog();
                        let skipped = now.duration_since(last_tick).as_millis() / PERIOD.as_millis() - 1;
                        if skipped > (super::LIFETIME.as_millis() / PERIOD.as_millis()) { break; }
                        stamp += STEP * skipped as u32;
                    }
                    last_tick = now;
                    let Some(route) = route else {
                        stamp += STEP;
                        continue;
                    };
                    let capture = audio.generation.load(SeqCst);
                    let context = Continuity {capture, route, stamp};
                    stamp += STEP;
                    if active && capture & 1 == 0 && self.expected == Some(context)
                        && context.stamp.is_multiple_of(25 * STEP) {
                        let bitrate = self.adapt.update(routes.direct_stats());
                        self.set_rate(bitrate);
                    }
                    let input = if active { audio.next_input(capture) } else { SILENCE };
                    let Ok(len) = self.encode(context, &input, &mut tx) else { break; };
                    if capture == audio.generation.load(SeqCst) && !call.cancel.is_cancelled() {
                        routes.send(&tx[..len]);
                    }
                    if !audio.pending.load(SeqCst) {
                        audio.output.force_push((now, jitter.tick(&mut self.decoder)));
                    }
                }
                packet = routes.receive() => {
                    let pending = audio.pending.load(SeqCst);
                    if let Some(packet) = routes.media(packet)
                        && routes.selected().is_some()
                        && jitter.insert(packet)
                    {
                        last_rx = Instant::now();
                        if pending { jitter.discard_backlog(); }
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reorder_drop_duplicates_and_resume_after_delay_change() {
        let mut codec = Codec::new().unwrap();
        let mut jitter = Jitter::default();
        let mut packet = |index: u32| {
            let mut bytes = (index * STEP).to_be_bytes().to_vec();
            bytes.extend(
                codec
                    .encoder
                    .encode_vec(&[200; SAMPLES], MAX_FRAME - 4)
                    .unwrap(),
            );
            bytes
        };
        assert!(jitter.insert(packet(0)));
        assert!(jitter.insert(packet(2)));
        assert!(!jitter.insert(packet(2)));
        assert!(jitter.insert(packet(1)));
        assert_eq!(jitter.tick(&mut codec.decoder), SILENCE);
        for i in 0..3 {
            jitter.tick(&mut codec.decoder);
            assert_eq!(jitter.last_played, Some(i * STEP));
        }
        for _ in 0..8 {
            jitter.tick(&mut codec.decoder);
        }
        assert!(!jitter.insert(packet(1)));
        // The remote clock now trails our original playout deadline by 160ms.
        assert!(jitter.insert(packet(3)));
        jitter.tick(&mut codec.decoder);
        jitter.tick(&mut codec.decoder);
        assert_eq!(jitter.last_played, Some(3 * STEP));
        // Never drain stale audio in a burst after jumping forward.
        assert!(jitter.insert(packet(4)));
        assert!(jitter.insert(packet(21)));
        assert_eq!(jitter.queue.len(), 1);
    }

    #[test]
    fn resume_rejects_in_flight_and_transport_buffered_speech() {
        let mut codec = Codec::new().unwrap();
        let mut packet = |index: u32| {
            let mut bytes = (index * STEP).to_be_bytes().to_vec();
            bytes.extend(
                codec
                    .encoder
                    .encode_vec(&[300; SAMPLES], MAX_FRAME - 4)
                    .unwrap(),
            );
            bytes
        };
        let mut jitter = Jitter::default();
        assert!(jitter.insert(packet(10)));
        jitter.discard_backlog();
        assert!(!jitter.insert(packet(10)));
        jitter.latest.as_mut().unwrap().1 -= Duration::from_secs(3);
        assert!(!jitter.insert(packet(11)));
        assert!(jitter.insert(packet(160)));
        assert_eq!(jitter.tick(&mut codec.decoder), SILENCE);
        jitter.tick(&mut codec.decoder);
        assert_eq!(jitter.last_played, Some(160 * STEP));
    }

    #[test]
    fn reconnect_starts_with_fresh_output_without_dropping_live_audio() {
        let audio = Audio::new();
        let alive = AtomicBool::new(true);
        audio.update_liveness(&alive, Duration::from_secs(2));
        assert!(!alive.load(SeqCst));
        for _ in 0..2 {
            audio.output.force_push((Instant::now(), SILENCE));
        }
        audio.update_liveness(&alive, Duration::ZERO);
        assert!(alive.load(SeqCst));
        audio.output.force_push((Instant::now(), [101; SAMPLES]));
        audio.update_liveness(&alive, PERIOD);
        audio.output.force_push((Instant::now(), [102; SAMPLES]));
        assert_eq!(audio.playout(), Some([101; SAMPLES]));
        assert_eq!(audio.playout(), Some([102; SAMPLES]));
    }

    #[test]
    fn mute_discards_queued_and_racing_capture() {
        let audio = Audio::new();
        let generation = audio.generation.load(SeqCst);
        audio.capture(&[101; SAMPLES]);
        audio.mute(true);
        audio.capture(&[102; SAMPLES]);
        audio.mute(false);
        audio
            .input
            .force_push((Instant::now(), generation, [103; SAMPLES]));
        let current = audio.generation.load(SeqCst);
        assert_eq!(audio.next_input(current), SILENCE);
        assert_eq!(audio.next_input(current), SILENCE);
        audio.capture(&[104; SAMPLES]);
        assert_eq!(audio.next_input(current), [104; SAMPLES]);
    }

    // A changing pitch makes an accidentally repeated frame much less
    // useful than recovering the missing audio from the next datagram.
    fn speech(count: u32, pauses: bool, bitrate: i32) -> Vec<Vec<u8>> {
        let mut encoder = Codec::new().unwrap().encoder;
        encoder.set_bitrate(Bitrate::Bits(bitrate)).unwrap();
        let mut phase = 0.0;
        (0..count)
            .map(|i| {
                let mut input = SILENCE;
                for (j, sample) in input.iter_mut().enumerate() {
                    let t = (i as usize * SAMPLES + j) as f32 / 48_000.;
                    let pitch = 147. + 35. * (t * 8.1).sin();
                    phase =
                        (phase + pitch * std::f32::consts::TAU / 48_000.) % std::f32::consts::TAU;
                    *sample = (3000. * (phase.sin() + 0.5 * (4. * phase).sin())) as i16;
                }
                if pauses && (35..50).contains(&(i % 100)) {
                    input = SILENCE;
                }
                let mut packet = (i * STEP).to_be_bytes().to_vec();
                packet.extend(encoder.encode_vec(&input, MAX_FRAME - 4).unwrap());
                packet
            })
            .collect()
    }

    #[test]
    fn isolated_loss_recovers_speech_onsets_without_delaying_the_following_packet() {
        for bitrate in [20_000, 24_000, 28_000, adapt::NORMAL] {
            let mut decoder = Codec::new().unwrap().decoder;
            let mut jitter = Jitter::default();
            let mut recovered = 0;
            // Lose exactly 1% of packets, always the first syllable after
            // 300 ms of silence. Ordinary concealment has no speech to extend.
            for (i, packet) in speech(500, true, bitrate).into_iter().enumerate() {
                if i % 100 != 50 {
                    assert!(jitter.insert(packet));
                }
                let frame = jitter.tick(&mut decoder);
                if i % 100 == 51 {
                    if frame.iter().any(|s| s.unsigned_abs() > 1000) {
                        recovered += 1;
                    }
                } else if i > 0 {
                    assert_eq!(jitter.last_played, Some((i as u32 - 1) * STEP));
                }
            }
            assert!(
                recovered >= 4,
                "recovered {recovered}/5 onsets at {bitrate}"
            );
        }
    }

    #[test]
    fn short_bursts_and_a_slower_sender_do_not_force_silent_restarts() {
        let mut decoder = Codec::new().unwrap().decoder;
        let mut jitter = Jitter::default();
        let packets = speech(120, false, adapt::NORMAL);
        for tick in 0..120 {
            // A burst of 3, then 4. At tick 90 the path becomes 40 ms slower.
            if !matches!(tick, 30..33 | 60..64 | 90..92) {
                let index = if tick >= 92 { tick - 2 } else { tick };
                assert_eq!(jitter.insert(packets[index].clone()), index != 90);
            }
            let frame = jitter.tick(&mut decoder);
            if tick > 0 {
                assert_ne!(frame, SILENCE, "unexpected gap at tick {tick}");
            }
            if matches!(tick, 34 | 65 | 89) {
                assert_eq!(jitter.last_played, Some((tick as u32 - 1) * STEP));
            }
            if tick >= 93 {
                assert_eq!(jitter.last_played, Some((tick as u32 - 2) * STEP));
            }
        }
    }

    #[test]
    fn delayed_burst_restarts_with_live_audio_on_the_first_available_tick() {
        let packets = speech(48, false, adapt::NORMAL);
        for held in [5, 6, 9] {
            let mut decoder = Codec::new().unwrap().decoder;
            let mut jitter = Jitter::default();
            for packet in &packets[..20] {
                assert!(jitter.insert(packet.clone()));
                jitter.tick(&mut decoder);
            }
            // An outage long enough to exhaust concealment, followed by a
            // single network delivery straddling the reorder queue limit.
            for _ in 0..held {
                jitter.tick(&mut decoder);
            }
            for packet in &packets[20..20 + held] {
                assert!(jitter.insert(packet.clone()));
            }
            for (tick, packet) in packets.iter().enumerate().skip(20 + held) {
                assert!(jitter.insert(packet.clone()));
                let frame = jitter.tick(&mut decoder);
                assert!(frame != SILENCE, "silent after {held} ticks at {tick}");
                assert_eq!(jitter.last_played, Some((tick as u32 - 1) * STEP));
            }
        }
    }

    #[test]
    fn unusable_pcm_does_not_hide_a_fresh_frame_in_the_same_callback() {
        let audio = Audio::new();
        let expired = Instant::now() - FRESH;
        audio.output.force_push((expired, [20; SAMPLES]));
        audio.output.force_push((Instant::now(), [21; SAMPLES]));
        assert_eq!(audio.playout(), Some([21; SAMPLES]));
        audio.input.force_push((expired, 0, [22; SAMPLES]));
        audio.capture(&[23; SAMPLES]);
        assert_eq!(audio.next_input(0), [23; SAMPLES]);
        audio.capture(&[24; SAMPLES]);
        audio.mute(true);
        audio.mute(false);
        audio.capture(&[25; SAMPLES]);
        assert_eq!(
            audio.next_input(audio.generation.load(SeqCst)),
            [25; SAMPLES]
        );
    }

    #[test]
    fn first_packet_after_a_boundary_contains_only_fresh_audio() {
        let mut tone = SILENCE;
        for (i, sample) in tone.iter_mut().enumerate() {
            *sample = (9000. * (i as f32 * std::f32::consts::TAU / 80.).sin()) as i16;
        }
        let encode = |codec: &mut Codec, context, input: &Frame| {
            let mut packet = [0; MAX_FRAME];
            let len = codec.encode(context, input, &mut packet).unwrap();
            packet[..len].to_vec()
        };
        let next = Continuity {
            capture: 0,
            route: (0, 1),
            stamp: 12 * STEP,
        };
        let mut fresh = tone;
        fresh.reverse();
        for boundary in [
            Continuity { capture: 1, ..next }, // mute
            Continuity { capture: 2, ..next }, // quick mute/unmute or reconnect
            Continuity {
                route: (1, 1),
                ..next
            }, // direct to home
            Continuity {
                route: (0, 2),
                ..next
            }, // new direct session
            Continuity {
                stamp: next.stamp + 2 * STEP,
                ..next
            }, // skipped ticks
        ] {
            let mut codec = Codec::new().unwrap();
            codec.set_rate(20_000);
            for i in 0..12 {
                encode(
                    &mut codec,
                    Continuity {
                        stamp: i * STEP,
                        ..next
                    },
                    &tone,
                );
            }
            let input = if boundary.capture == 1 {
                &SILENCE
            } else {
                &fresh
            };
            let packet = encode(&mut codec, boundary, input);
            let clean = encode(&mut Codec::new().unwrap(), boundary, input);
            // This includes the in-band repair. Only the actual mute
            // should encode silence. Every switch keeps the new waveform.
            assert_eq!(packet, clean, "{boundary:?}");
            assert_eq!(codec.bitrate, adapt::NORMAL);
        }
    }
}
