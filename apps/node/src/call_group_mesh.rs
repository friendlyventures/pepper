use super::*;

#[derive(Default)]
struct Offer {
    generation: i64,
    data: Option<String>,
    expires: i64,
}

pub(super) struct Edge {
    id: Uuid,
    pair: [usize; 2],
    offers: [Offer; 2],
    confirmed: [bool; 2],
    deadline: i64,
}

impl Edge {
    fn new(a: usize, b: usize, time: i64) -> Self {
        Self {
            id: Uuid::new_v4(),
            pair: [a, b],
            offers: Default::default(),
            confirmed: [false; 2],
            deadline: time + RING_MS,
        }
    }
    pub(super) fn includes(&self, i: usize) -> bool {
        self.pair.contains(&i)
    }
    fn ready(&self) -> bool {
        self.confirmed == [true, true]
    }
    pub(super) fn expired(&self, time: i64) -> bool {
        !self.ready() && self.deadline <= time
    }
    pub(super) fn prune(&mut self, time: i64) {
        for offer in &mut self.offers {
            // Keep the generation watermark for already delivered candidates.
            if offer.expires <= time {
                offer.data = None;
            }
        }
    }
    pub(super) fn view(&self, i: usize, ids: &[EndpointId; 3]) -> Value {
        let side = usize::from(self.pair[1] == i);
        let peer = ids[self.pair[1 - side]];
        let offer = &self.offers[1 - side];
        let signal = offer.data.as_ref().map(
            |data| json!({"data":data,"generation":offer.generation,"expiresAt":offer.expires}),
        );
        json!({"id":self.id,"peer":peer,"role":if ids[i]<peer {"caller"}else{"answerer"},
            "signal":signal,"ready":self.ready()})
    }
    fn signal(&mut self, side: usize, generation: i64, data: String, time: i64) -> Result<bool> {
        ensure!(
            (1..=MAX_SEQ).contains(&generation) && (1..=16384).contains(&data.len()),
            Denied::Invalid
        );
        let old = &self.offers[side];
        if generation == old.generation && old.data.as_ref() == Some(&data) {
            return Ok(false);
        }
        ensure!(generation > old.generation, Denied::CallUnavailable);
        if self.ready() {
            self.deadline = time + RING_MS;
        }
        self.confirmed = [false; 2];
        self.offers[side] = Offer {
            generation,
            data: Some(data),
            expires: time + RING_MS,
        };
        Ok(true)
    }
    fn confirm(&mut self, side: usize, generation: i64, remote: i64) -> Result<bool> {
        ensure!(
            self.offers[side].generation == generation
                && self.offers[1 - side].generation == remote
                && generation > 0
                && remote > 0,
            Denied::CallUnavailable
        );
        if self.confirmed[side] {
            return Ok(false);
        }
        ensure!(
            self.offers.iter().all(|o| o.data.is_some()),
            Denied::CallUnavailable
        );
        self.confirmed[side] = true;
        Ok(true)
    }
}

impl Room {
    // Establish the first pair before attempting any edges to the third.
    pub(super) fn connect(&mut self, time: i64) {
        let selected: Vec<_> = (0..3)
            .filter(|&i| !self.seats[i].done && self.seats[i].device.is_some())
            .collect();
        if self.edges.is_empty() && selected.len() >= 2 {
            self.edges.push(Edge::new(selected[0], selected[1], time));
        }
        if !self.edges.is_empty() && self.edges.iter().all(Edge::ready) {
            for edge in &self.edges {
                for i in edge.pair {
                    self.seats[i].admitted = true;
                }
            }
            if selected.len() == 3 && self.edges.len() == 1 {
                let first = self.edges[0].pair;
                let third = selected.into_iter().find(|n| !first.contains(n)).unwrap();
                for i in first {
                    self.edges.push(Edge::new(i, third, time));
                }
            }
        }
    }
    pub(super) fn failed(
        &mut self,
        members: &HashMap<EndpointId, Member>,
        e: usize,
        time: i64,
    ) -> Result<()> {
        let [a, b] = self.edges[e].pair;
        match (self.seats[a].admitted, self.seats[b].admitted) {
            (true, false) => self.remove(members, b, time, "interrupted"),
            (false, true) => self.remove(members, a, time, "interrupted"),
            _ => self.close(members, time, "interrupted"),
        }
    }
    pub(super) fn exchange(
        &mut self,
        members: &HashMap<EndpointId, Member>,
        i: usize,
        op: Op,
        time: i64,
    ) -> Result<()> {
        ensure!(self.seats[i].device.is_some(), Denied::CallUnavailable);
        let (peer, edge) = match op {
            Op::Signal { peer, edge, .. }
            | Op::Ready { peer, edge, .. }
            | Op::Failed { peer, edge, .. } => (peer, edge),
            _ => unreachable!(),
        };
        let n = self
            .edges
            .iter()
            .position(|e| e.id == edge && e.includes(i))
            .ok_or(Denied::CallUnavailable)?;
        let e = &mut self.edges[n];
        let side = usize::from(e.pair[1] == i);
        let j = e.pair[1 - side];
        ensure!(self.roster.0[j] == peer, Denied::CallUnavailable);
        match op {
            Op::Signal {
                generation, data, ..
            } => {
                if e.signal(side, generation, data, time)? {
                    members[&peer].wake();
                }
            }
            Op::Ready {
                generation,
                peer_generation,
                ..
            } => {
                if e.confirm(side, generation, peer_generation)? && e.ready() {
                    self.connect(time);
                    self.wake(members);
                }
            }
            Op::Failed { .. } => self.failed(members, n, time)?,
            _ => unreachable!(),
        }
        Ok(())
    }
}
