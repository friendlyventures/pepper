# Pepper Inbox for Dot

This acceptance test requires a separate Dot gateway and worker that support the [Pepper bot protocol](../../docs/bots/v1/start.md). Check that the worker dials `pepper/bot/1` and reads `PEPPER_NODE_ID`, `PEPPER_BOT_ID`, `PEPPER_BOT_TOKEN_FILE` and `PEPPER_RELAY_URLS`. The test also enables `PEPPER_OWNER_PHOTOS` and `PEPPER_GROUP_REPLIES`. The gateway needs matching event names and `pepper_` tools. A directory rename alone cannot update the protocol.

Group replies are optional. Subscribe the same Dot to `pepper.group_message` in addition to `pepper.owner_dm`, enable `PEPPER_GROUP_REPLIES=1`, then check both subscriptions with `pepper_status`. In **Manage node → Bots**, choose **Selected groups** and grant the intended groups access. Add the bot as a member. Anyone in those groups can use the mention picker or reply to the bot's message. No standalone posting grant is needed. Group replies are visible to everyone there. The same personal Dot retains its permissions and must keep private context out of group replies.

## Run the disposable acceptance test

The test starts two temporary Pepper nodes, a relay, the worker and a local HTTPS gateway. It uses synthetic messages and a test subscriber that verifies signed callbacks and calls the MCP tools. It covers remote members, threaded replies, revocation, restart and private messages without production credentials.

Place a compatible checkout at `../dot-pepper-bridge`. From the Pepper root, with Python 3.11+, Node.js 24+ and OpenSSL 3+ on your path, run

```sh
python3 -m venv ../dot-pepper-bridge/worker/.venv
../dot-pepper-bridge/worker/.venv/bin/python -m pip install -r ../dot-pepper-bridge/worker/requirements.txt
cargo test --locked --manifest-path apps/node/Cargo.toml --test node dot_bridge_owner_dm -- --ignored --nocapture
```

For another checkout, set `PEPPER_DOT_BRIDGE_DIR` to its absolute path. The test uses `worker/.venv/bin/python` there by default. Set `PEPPER_DOT_BRIDGE_PYTHON` to the absolute path of another virtual environment’s Python executable to reuse installed dependencies.
