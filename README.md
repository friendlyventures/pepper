# Pepper

Pepper is a self-hosted messenger for one-to-one conversations and small groups. You can run a node for your family, a friend can run another, and everyone can share a group chat.

[Download Pepper for iOS, Android, macOS, Windows or Linux](https://peppermessenger.com/download) · [Run a node with Docker Compose](https://github.com/friendlyventures/pepper-node) · [Build a bot](docs/bots/v1/start.md)

## How it works

Your devices sync with your node. Each account has its own SQLite archive. One Docker volume holds the databases, keys and media, so you can include your conversations in your regular backups without requesting an export.

When you message someone on another node, your node sends them a copy. [Iroh](apps/node/README.md#direct-connections) handles NAT traversal and switches to direct UDP when possible. If a direct connection is unavailable, traffic goes through a relay. You don’t need a VPN or a public port for messaging.

**Choose a node you trust.** Iroh encrypts each connection, including those that use a relay. Relay operators can see endpoint IDs and traffic patterns. The operators of the nodes storing a conversation can read its messages and media. Pepper has no device-to-device end-to-end encryption.

Pepper is in pilot testing and has not had an independent security assessment. Use test data. See the [security policy](SECURITY.md) to report a vulnerability privately.

## Run a node

For a new node, use a trusted machine with Docker Compose and Linux containers on AMD64 or ARM64. Already running Pepper? [Keep your existing volume](apps/node/README.md#upgrading-and-backing-up-an-archive). An empty volume creates a different node.

**The first person to register becomes the owner.** Keep the setup page and QR code private. On a shared host, [set a registration password](apps/node/README.md#registration-settings) before starting the node.

On a private host, run these commands in an empty directory. The Compose file
comes from the current `pepper-node` `main` branch; inspect its image, port and
volume settings before starting it.

```sh
curl -fsSL https://raw.githubusercontent.com/friendlyventures/pepper-node/main/compose.quickstart.yaml -o compose.yaml
docker compose up -d
docker compose ps
```

1. Once the service is healthy, open [the setup page](http://127.0.0.1:8782/) on the Docker host or [use an SSH tunnel](https://github.com/friendlyventures/pepper-node#start-a-new-node). Scan the QR code in Pepper and create a passkey.
2. Choose **Share my contact** to connect with someone on another node. Use **Invite to my node** to give someone an account on yours.
3. [Back up the entire volume](apps/node/README.md#upgrading-and-backing-up-an-archive). Keep it mounted at `/data` when you replace the container. A passkey alone can’t restore an archive.

## Documentation

- [Using Pepper](docs/using-pepper.md) covers everyday messaging and [notifications](PUSH.md).
- The [node operator guide](apps/node/README.md) covers registration, connectivity, updates and recovery.
- The [development guide](docs/development.md) covers running two nodes locally and building the clients.

To try the source on macOS or Linux, install Node.js 26, stable Rust and a C
compiler, then run `npm ci` and `npm run demo`. The development guide has
platform build steps and checks for each area of the code.

## Contributing

For a bug report, include the platform, app and node versions, and steps to reproduce with test data. For a pull request, describe the change and how you tested it. Keep private conversations, invitations and credentials out of reports and patches. See [CONTRIBUTING.md](CONTRIBUTING.md) for the contribution guide.

Pepper is licensed under the [Apache License 2.0](LICENSE). See [ASSETS.md](ASSETS.md) for bundled media and third-party notices.
