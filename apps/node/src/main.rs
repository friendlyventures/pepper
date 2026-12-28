mod bot_admin;
mod bots;
mod contact;
mod device;
mod federation;
mod file_preview;
mod node;
mod protocol;
mod proxy;
mod runtime;
mod setup;
mod sql_numbers;
mod store;

#[cfg(test)]
mod tests;

use anyhow::{Result, ensure};
use clap::Parser;
use iroh::{EndpointId, RelayUrl};
use std::{net::SocketAddr, path::PathBuf};
use store::{Shared, Store};

#[derive(Parser)]
#[command(
    version,
    about = "A shared Pepper node or a standalone transport relay"
)]
enum Command {
    /// Run the isolated, archive-free document preview service.
    #[command(hide = true)]
    PreviewService {
        #[arg(long)]
        socket: PathBuf,
    },
    /// Create a private archive and print its endpoint public key.
    Init {
        #[arg(long)]
        data: PathBuf,
        #[arg(long, default_value = "Node")]
        name: String,
    },
    /// Create a single-use, ten-minute owner code for the private Manage node page.
    AdminCode {
        #[arg(long)]
        data: PathBuf,
    },
    /// Check or purge a disposable bot pilot while the node is stopped.
    PilotPurge {
        #[arg(long)]
        data: PathBuf,
        #[arg(long)]
        owner: EndpointId,
        #[arg(long)]
        bot: EndpointId,
        #[arg(long)]
        pilot: uuid::Uuid,
        #[arg(long)]
        apply: bool,
    },
    /// Print this node's endpoint public key.
    Id {
        #[arg(long)]
        data: PathBuf,
    },
    /// List the owner and member identities on this node.
    People {
        #[arg(long)]
        data: PathBuf,
    },
    /// Allow messages from this verified endpoint and add it to the address book.
    Peer {
        #[arg(long)]
        data: PathBuf,
        #[arg(long)]
        id: EndpointId,
        #[arg(long)]
        name: String,
    },
    /// List paired device IDs and labels.
    Devices {
        #[arg(long)]
        data: PathBuf,
        #[arg(long)]
        person: Option<EndpointId>,
    },
    /// Revoke a linked device.
    Revoke {
        #[arg(long)]
        data: PathBuf,
        #[arg(long)]
        person: Option<EndpointId>,
        #[arg(long)]
        id: String,
    },
    /// Run the node service. Terminate TLS in a trusted local reverse proxy.
    Serve {
        #[arg(long)]
        data: PathBuf,
        #[arg(long, default_value = "127.0.0.1:8781")]
        bind: SocketAddr,
        /// Override the stock relays. Repeat for each operator-approved relay.
        #[arg(long)]
        relay: Vec<RelayUrl>,
        #[arg(long)]
        web: Option<PathBuf>,
        /// Accept pairing, sync and submission over authenticated Iroh streams.
        #[arg(long)]
        iroh_devices: bool,
        /// Serve the private pairing page. For Docker, use --setup-ui=0.0.0.0:8782
        /// and publish container port 8782 to a trusted interface.
        #[arg(long, requires = "iroh_devices", num_args = 0..=1, default_missing_value = "127.0.0.1:8782")]
        setup_ui: Option<SocketAddr>,
        /// Serve only the private pairing page on a Unix socket in a private directory.
        #[arg(long, requires = "iroh_devices", conflicts_with = "setup_ui")]
        setup_socket: Option<PathBuf>,
        /// Directory containing the private setup page assets.
        #[arg(long, default_value = "/setup")]
        setup_root: PathBuf,
        /// Also forward a private Unix socket to this loopback listener.
        #[arg(long)]
        proxy_socket: Option<PathBuf>,
    },
    /// Run an Iroh packet relay. Supply --allow for each authorized endpoint.
    Relay {
        #[arg(long, default_value = "127.0.0.1:8780")]
        bind: SocketAddr,
        #[arg(long)]
        allow: Vec<EndpointId>,
        /// Also forward a private Unix socket to this loopback listener.
        #[arg(long)]
        proxy_socket: Option<PathBuf>,
    },
}

fn main() -> Result<()> {
    // The preview worker needs neither a node runtime nor any account data.
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--render-preview")) {
        return file_preview::worker();
    }
    run()
}

#[tokio::main(worker_threads = 4)]
async fn run() -> Result<()> {
    match Command::parse() {
        Command::PreviewService { socket } => file_preview::service(&socket).await?,
        Command::Init { data, name } => println!("{}", Store::open(&data, Some(&name))?.account.id),
        Command::AdminCode { data } => println!("{}", bots::issue_code(&data)?),
        Command::PilotPurge {
            data,
            owner,
            bot,
            pilot,
            apply,
        } => store::pilot::purge(&data, owner, bot, pilot, apply)?,
        Command::Id { data } => println!("{}", Store::open(&data, None)?.account.id),
        Command::Peer { data, id, name } => Store::open(&data, None)?.peer(id, &name)?,
        Command::People { data } => node::list(&data)?,
        Command::Devices { data, person } => {
            for (id, label) in node::account(&data, person)?.devices()? {
                println!("{id}\t{label}");
            }
        }
        Command::Revoke { data, id, person } => node::account(&data, person)?.revoke(&id)?,
        Command::Relay {
            bind,
            allow,
            proxy_socket,
        } => {
            ensure!(bind.ip().is_loopback(), "relay must bind to loopback");
            federation::relay(bind, allow, proxy_socket).await?;
        }
        Command::Serve {
            data,
            bind,
            relay,
            web,
            iroh_devices,
            setup_ui,
            setup_socket,
            setup_root,
            proxy_socket,
        } => {
            ensure!(bind.ip().is_loopback(), "device API must bind to loopback");
            let external = match std::env::var("PEPPER_IROH_ADDR") {
                Err(std::env::VarError::NotPresent) => None,
                Ok(value) if value.trim().is_empty() => None,
                value => Some(federation::advertised_addr(&value?)?),
            };
            let relay = pepper_relays::Relays::configured(relay).map_err(anyhow::Error::msg)?;
            // Store::open can migrate an archive. Fence writers before opening it.
            let (_lock, initialize) =
                runtime::acquire(&data, setup_ui.is_some() || setup_socket.is_some())?;
            let mut store = Store::open(&data, initialize.then_some("Node"))?;
            if let Some(expected) = std::env::var_os("PEPPER_EXPECTED_NODE_ID") {
                ensure!(
                    expected == store.account.id.to_string().as_str(),
                    "wrong archive identity"
                );
            }
            store.check_writable()?;
            store.configure_registration()?;
            let endpoint =
                federation::bind_primary(store.key.clone(), relay.clone(), iroh_devices, external)
                    .await?;
            let db = Shared::new(store).with_federation(endpoint.clone(), relay.clone());
            let device_server = device::prepare(db.clone(), bind, web, proxy_socket).await?;
            let setup_server =
                setup::prepare(db.clone(), setup_ui, setup_socket, &setup_root).await?;
            let members = if iroh_devices {
                let (members, people) =
                    node::Node::open(data, relay.clone(), db.clone(), external).await?;
                db.run(move |owner| {
                    owner.people = Some(people);
                    Ok(())
                })
                .await?;
                if !members.bots.retired() {
                    bots::profiles::start(members.bots.clone(), endpoint.clone(), relay.clone());
                }
                Some(members)
            } else {
                None
            };
            let invitations = db.clone();
            tokio::select! {
                result=device_server=>result?,
                result=setup_server=>result?,
                result=async {
                    match members {
                        Some(members) => {
                            let hub = members.bots.clone();
                            tokio::select! {
                                result=members.serve()=>result,
                                _=hub.watch_profiles()=>anyhow::bail!("bot profile sync stopped"),
                                _=bot_admin::deliver_invitations(invitations)=>anyhow::bail!("invitation delivery stopped"),
                            }
                        },
                        None => std::future::pending().await,
                    }
                }=>result?,
                _=federation::listen(db.clone(),endpoint.clone())=>anyhow::bail!("federation listener stopped"),
                result=contact::dispatch(db.clone(),endpoint.clone(),relay.clone())=>result?,
                result=federation::dispatch(db,endpoint.clone(),relay)=>result?,
                result=runtime::shutdown()=>result?,
            }
            endpoint.close().await;
        }
    }
    Ok(())
}
