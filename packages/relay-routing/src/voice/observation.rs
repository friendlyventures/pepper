//! Optional same-socket discovery through the device's own paired home.
//! The ALPN carries no application data. The authenticated owner channel must
//! install a permit and return the observation to that device alone. Neither
//! this probe nor its result authorizes a peer or proves WAN reachability.

use super::*;

/// Advertise on the owner endpoint only after deploying the permit handler.
/// Do not add this to federated protocols or to a media endpoint's listeners.
pub const PROTOCOL: &[u8] = b"pepper/voice-observe/1";
const WINDOW: Duration = Duration::from_secs(5);

/// Home side. Issue once for the ephemeral ID from an accepted, authorized
/// device's request. The owner must discard outstanding permits on revocation.
pub struct Permit {
    device: EndpointId,
    deadline: Instant,
}

impl Permit {
    pub fn new(device: EndpointId, authorized_until: Instant) -> Self {
        Self {
            device,
            deadline: authorized_until.min(Instant::now() + WINDOW),
        }
    }

    /// Call after the QUIC handshake, consuming the permit indexed by remote_id.
    /// Keep the connection alive until the client closes or the permit expires.
    /// Report only the authenticated sender's selected IP, never a claimed IP.
    pub fn observe(self, connection: &Connection) -> Result<EndpointAddr> {
        if Instant::now() >= self.deadline {
            return Err(ErrorKind::TimedOut.into());
        }
        if connection.remote_id() != self.device {
            return Err(ErrorKind::PermissionDenied.into());
        }
        Ok(EndpointAddr::new(self.device).with_ip_addr(direct_ip(connection)?))
    }
}

fn direct_ip(connection: &Connection) -> Result<SocketAddr> {
    let paths = connection.paths();
    if connection.alpn() != PROTOCOL
        || connection.close_reason().is_some()
        || !paths.iter().all(|path| path.is_ip())
    {
        return Err(ErrorKind::PermissionDenied.into());
    }
    if let Some(path) = paths.iter().find(|path| path.is_selected())
        && let TransportAddr::Ip(addr) = path.remote_addr()
        && usable(addr, addr.ip().is_loopback())
    {
        return Ok(*addr);
    }
    Err(ErrorKind::NotConnected.into())
}

/// One outstanding request tied to this socket and accepted call generation.
pub struct Pending<'a> {
    endpoint: &'a VoiceEndpoint,
    proof: Proof,
}

/// One-shot, non-transferable proof for native bridges that receive a report
/// on a later callback. Retains no reported address.
pub struct Proof {
    device: EndpointId,
    home: Connection,
    deadline: Instant,
}

impl VoiceEndpoint {
    /// The paired ID comes from local account state. Supply addresses only from
    /// that home's authenticated deployment confirmation, never a call peer.
    /// None means the home has not advertised observation. No dial in that case.
    pub async fn probe_home(
        &mut self,
        paired_id: EndpointId,
        confirmed: Option<EndpointAddr>,
    ) -> Result<Pending<'_>> {
        let addr = confirmed.ok_or(ErrorKind::Unsupported)?;
        self.validate(paired_id, &addr)?;
        if self.observation_started {
            return Err(ErrorKind::AlreadyExists.into());
        }
        // A fresh ephemeral endpoint ID is the one-shot correlation ID. Never
        // open a second window for a delayed response after cancellation.
        self.observation_started = true;
        let deadline = self.expires.min(Instant::now() + WINDOW);
        let home = timeout_at(deadline, self.endpoint.connect(addr, PROTOCOL))
            .await
            .map_err(|_| ErrorKind::TimedOut)?
            .map_err(|_| ErrorKind::ConnectionAborted)?;
        if home.remote_id() != paired_id {
            return Err(ErrorKind::PermissionDenied.into());
        }
        direct_ip(&home)?;
        // The caller might still be waiting on owner signaling at the deadline.
        let guard = home.clone();
        tokio::spawn(async move {
            if timeout_at(deadline, guard.closed()).await.is_err() {
                guard.close(0u32.into(), b"");
            }
        });
        Ok(Pending {
            endpoint: self,
            proof: Proof {
                device: self.endpoint.id(),
                home,
                deadline,
            },
        })
    }
}

impl Pending<'_> {
    /// Use the same endpoint for confirmation after the owner callback.
    pub fn into_proof(self) -> Proof {
        self.proof
    }

    /// Consume one response from the authenticated owner channel. Use the
    /// channel's verified ID, never an ID from the untrusted response body.
    /// The resulting candidates are for this negotiation only.
    pub fn confirm(
        self,
        authenticated_home: EndpointId,
        call_id: &str,
        generation: u64,
        report: EndpointAddr,
    ) -> Result<EndpointAddr> {
        self.proof.confirm(
            self.endpoint,
            authenticated_home,
            call_id,
            generation,
            report,
        )
    }
}

impl Proof {
    /// See Pending::confirm. Bind the callback to the original endpoint even
    /// if multiple handles refer to the same call and generation.
    pub fn confirm(
        self,
        endpoint: &VoiceEndpoint,
        authenticated_home: EndpointId,
        call_id: &str,
        generation: u64,
        report: EndpointAddr,
    ) -> Result<EndpointAddr> {
        endpoint.check_live()?;
        if Instant::now() >= self.deadline {
            return Err(ErrorKind::TimedOut.into());
        }
        if self.home.remote_id() != authenticated_home
            || endpoint.binding != binding(call_id, generation)?
            || self.device != endpoint.endpoint.id()
            || report.id != self.device
            || report.addrs.len() != 1
        {
            return Err(ErrorKind::PermissionDenied.into());
        }
        let observed = report.ip_addrs().next().ok_or(ErrorKind::InvalidData)?;
        if !usable(observed, endpoint.loopback)
            || observed.is_ipv4() != direct_ip(&self.home)?.is_ipv4()
        {
            return Err(ErrorKind::InvalidData.into());
        }
        // The paired grant proves which local socket was observed, even
        // when the owner is on the same LAN. Remote targets remain filtered.
        let _ = endpoint.observed_socket.set(());
        let mut result = report;
        // Preserve verified public candidates even on multi-interface devices.
        if let Some(discovery) = &endpoint.discovery {
            for addr in &discovery.reflexive {
                result = result.with_ip_addr(*addr);
            }
        }
        for local in endpoint.addr().ip_addrs() {
            if result.addrs.len() == MAX_CANDIDATES {
                break;
            }
            result = result.with_ip_addr(*local);
        }
        Ok(result)
    }
}

impl Drop for Proof {
    fn drop(&mut self) {
        self.home.close(0u32.into(), b"");
    }
}

#[cfg(test)]
mod tests;
