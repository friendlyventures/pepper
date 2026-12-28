use super::{LOG_PATHS, device, selected_path};
use iroh::endpoint::{Closed, Connection, PathEvent};
use std::{pin::Pin, time::Instant};
use tokio::sync::oneshot;
use tokio_stream::StreamExt;

// Subscribe at accept so a large first request doesn't hide a path change.
// Only report sessions that reached the existing response log.
pub(crate) fn start(connection: &Connection) -> Option<oneshot::Sender<()>> {
    if !*LOG_PATHS || connection.alpn() != device::PROTOCOL {
        return None;
    }
    let summary = observe(connection);
    let (ready, responded) = oneshot::channel();
    tokio::spawn(async move {
        if let Some(s) = summary.await
            && responded.await.is_ok()
        {
            eprintln!(
                "iroh role=device summary initial={} last={} first_direct_ms={} missed={} \
                 direct_rx={} direct_tx={} relay_rx={} relay_tx={} unknown_rx={} unknown_tx={}",
                s.initial,
                s.last,
                s.first_direct_ms.unwrap_or(-1),
                s.missed,
                s.direct_rx,
                s.direct_tx,
                s.relay_rx,
                s.relay_tx,
                s.unknown_rx,
                s.unknown_tx
            );
        }
    });
    Some(ready)
}

#[derive(Default)]
pub(crate) struct Summary {
    initial: &'static str,
    last: &'static str,
    first_direct_ms: Option<i128>,
    pub(crate) missed: u64,
    pub(crate) direct_rx: u64,
    pub(crate) direct_tx: u64,
    relay_rx: u64,
    relay_tx: u64,
    unknown_rx: u64,
    unknown_tx: u64,
}

// Both observers are independent of the connection's lifetime. Closed events
// include the final counters even for paths retired before connection close.
pub(crate) fn observe(connection: &Connection) -> impl Future<Output = Option<Summary>> + use<> {
    let start = Instant::now();
    let mut events = connection.path_events();
    // Register before the last strong handle can disappear.
    let closed: Pin<Box<dyn Future<Output = Option<Closed>> + Send>> =
        Box::pin(connection.weak_handle().closed());
    let initial = selected_path(connection);
    async move {
        let mut s = Summary {
            initial,
            last: initial,
            first_direct_ms: (initial == "direct").then_some(0),
            ..Summary::default()
        };
        while let Some(event) = events.next().await {
            match event {
                PathEvent::Selected { remote_addr, .. } => {
                    s.last = if remote_addr.is_ip() {
                        s.first_direct_ms
                            .get_or_insert(start.elapsed().as_millis() as i128);
                        "direct"
                    } else if remote_addr.is_relay() {
                        "relay"
                    } else {
                        "unknown"
                    };
                }
                PathEvent::Closed {
                    remote_addr,
                    last_stats,
                    ..
                } => {
                    if remote_addr.is_ip() {
                        s.direct_rx += last_stats.udp_rx.bytes;
                        s.direct_tx += last_stats.udp_tx.bytes;
                    } else if remote_addr.is_relay() {
                        s.relay_rx += last_stats.udp_rx.bytes;
                        s.relay_tx += last_stats.udp_tx.bytes;
                    }
                }
                PathEvent::Lagged { missed, .. } => s.missed += missed,
                _ => {}
            }
        }
        let totals = closed.await?.stats;
        s.finish(totals.udp_rx.bytes, totals.udp_tx.bytes);
        Some(s)
    }
}

impl Summary {
    fn finish(&mut self, rx: u64, tx: u64) {
        // No guessing the route of a discarded close or selection event.
        self.unknown_rx = rx.saturating_sub(self.direct_rx + self.relay_rx);
        self.unknown_tx = tx.saturating_sub(self.direct_tx + self.relay_tx);
        if self.missed != 0 {
            self.first_direct_ms = None;
            self.last = "unknown";
        }
    }
}

#[test]
fn missing_events_leave_bytes_and_selection_unattributed() {
    let mut s = Summary {
        last: "direct",
        first_direct_ms: Some(8),
        direct_rx: 100,
        relay_tx: 200,
        missed: 2,
        ..Summary::default()
    };
    s.finish(110, 215);
    assert_eq!((s.unknown_rx, s.unknown_tx), (10, 15));
    assert_eq!((s.first_direct_ms, s.last), (None, "unknown"));
}
