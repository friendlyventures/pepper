//! Keep the available rendezvous points identical for nodes and native clients.
//! A peer may be listening on any of them, independently of our own choice.
pub mod device;
mod maps;
mod public;
mod social;
pub mod voice;
pub use maps::maps_preview_url;
pub use public::{amazon_product, public_preview_url};
pub use social::social_preview_url;

/// Shared wire policy for optional preview queries. Check the raw spelling
/// without decoding or dropping parameters that could change the destination.
pub fn valid_preview_query(query: &str) -> bool {
    let mut search = false;
    let mut rules = false;
    for pair in query.split('&') {
        match pair {
            "s=" if !search => search = true,
            "igrules=true" | "igrules=false" if !rules => rules = true,
            _ => return false,
        }
    }
    true
}

use iroh::{
    Endpoint, EndpointAddr, EndpointId, RelayUrl,
    defaults::prod,
    endpoint::{BindOpts, Builder, presets},
};
use std::{net::Ipv4Addr, sync::Arc};

/// Let Iroh upgrade from the configured relays to direct UDP without
/// publishing endpoint identities to a discovery service. IPv6 is already
/// optional. Make IPv4 optional too so a failed UDP bind still allows relay.
pub fn endpoint_builder() -> Builder {
    Endpoint::builder(presets::Minimal)
        .bind_addr_with_opts(
            (Ipv4Addr::UNSPECIFIED, 0),
            BindOpts::default().set_is_required(false),
        )
        .expect("valid IPv4 default route on a fresh endpoint")
}

#[derive(Clone)]
pub struct Relays(Arc<[RelayUrl]>);

impl Default for Relays {
    fn default() -> Self {
        Self(Arc::from([
            prod::default_na_east_relay().url,
            prod::default_na_west_relay().url,
        ]))
    }
}

impl Relays {
    /// Explicit relays replace the stock set entirely, including for loopback tests.
    pub fn configured(mut urls: Vec<RelayUrl>) -> Result<Self, &'static str> {
        if urls.is_empty() {
            return Ok(Self::default());
        }
        for url in &urls {
            let local = matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost"));
            if !(url.scheme() == "https" || (local && url.scheme() == "http"))
                || url.host().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
            {
                return Err("use an operator-approved HTTPS relay (HTTP allowed on loopback only)");
            }
        }
        let mut seen = std::collections::HashSet::new();
        urls.retain(|url| seen.insert(url.clone()));
        Ok(Self(urls.into()))
    }

    pub fn urls(&self) -> &[RelayUrl] {
        &self.0
    }

    pub fn address(&self, peer: EndpointId) -> EndpointAddr {
        self.0.iter().fold(EndpointAddr::new(peer), |addr, url| {
            addr.with_relay_url(url.clone())
        })
    }
}
