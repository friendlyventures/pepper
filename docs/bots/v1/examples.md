# Bot examples

Build a [native dashboard](#native-dashboard-in-python), compose a [camera kit](#native-collections-in-python) or try the chat examples. Start locally without connecting to Pepper.

## Personal app example

Use the [app download and setup instructions](https://peppermessenger.com/bots/apps#run) for a private shopping list. Use a dedicated bot and test accounts. Basket opens a list for **every eligible account** and ignores chat messages.

Check off **Milk** on one account. Open a paired device to see the change. A second account still needs milk. Stop Basket with Ctrl+C and use the [restore instructions](https://peppermessenger.com/bots/apps#run) before changing permissions. See [Personal apps](https://docs.peppermessenger.com/bots/v1/protocol.html#personal-apps) for the wire exchange.

## Native dashboard in Python

The [Python SDK](https://github.com/friendlyventures/pepper/tree/main/examples/bots/python) includes a home lighting simulator and a camera kit. Copy [pepper_ui.py](https://github.com/friendlyventures/pepper/blob/main/examples/bots/python/pepper_ui.py) and [studio.py](https://github.com/friendlyventures/pepper/blob/main/examples/bots/python/studio.py) into the same folder. With Python 3.11 or later, preview the wire data offline.

```sh
python3 studio.py home
python3 studio.py home-active
python3 studio.py gear
python3 studio.py gear-pack > kit.json
```

Each component returns a JSON-ready block. Write ordinary functions to compose parts of a screen. A `View` takes a stable ID, title and children. Call `wire()` to obtain a fresh publication snapshot.

```python
from pepper_ui import Button, Panel, Range, Text, Toggle, View, When

def room(lights, level):
    return Panel(
        Toggle("reading", "Reading lights", value=lights),
        When("reading", "true",
             Panel(Text("Desk and sofa lamps"), motion="rise")),
        Range("brightness", "Brightness", min=0, max=100, step=5, value=level, unit="%"),
        Button("apply", "Apply scene"),
    )

view = View("home", "At home", room(False, 35), fallback="Evening · 35%").wire()
```

Switch on the reading lights. The client reveals the panel immediately. Move the range to 70 and tap **Apply scene**. The action sends `{"reading":"true","brightness":"70"}` as fields. The full example checks owner, surface, revision and values, saves a new publication in SQLite, updates the illustrated skyline and acknowledges the event. It changes no physical devices. Compare [the two states](https://github.com/friendlyventures/pepper/tree/main/docs/bots/v1/fixtures) under `home.json` and `home-active.json`.

To run it in Pepper, use the repository’s Python directory. Install `requirements.txt`, follow the [setup guide](https://docs.peppermessenger.com/bots/v1/start.md) and use a dedicated owner-only bot with direct messages and owner alerts. Stop other workers for that bot. Run `python3 bot.py --home scene.sqlite` in a private writable folder. This demo acknowledges unrelated events without answering them. Preserve the database across restarts. Keep the worker and state file private.

## Native collections in Python

The gear fixture starts with two Sony cameras. Search for **Sony** to find the models in the pack. A search for **A7IV** finds **Sony α7 IV** by alias. The inline options still offer the camera category and tripod before the pack arrives.

```python
from studio import GEAR, gear

view = gear()
assert view["blocks"][0]["collection"]["pack"] == GEAR.digest
packed = gear(packed=True)
resized = gear(count=3)
```

A tap sends `pack` and the client previews a move to **Packed**. To implement this example, return `packed` for that action and `view` for `restore`. An edit sends `resize` with only `bodies`. Validate the count, persist it and rebuild the tile and its editor together. The `add` action sends a single `equipment` string. It may be custom text. The fixture demonstrates rendering and action shapes. Your worker owns the kit, its members and saved edits.

### Publish a pack and a view

Use a dedicated authenticated connection as in [bot.py](https://github.com/friendlyventures/pepper/blob/main/examples/bots/python/bot.py). For example, on a connection to the trusted peer, pass a persisted 64-character lowercase hex request ID and its saved view to this function.

```python
from bot import AppSession, publish_pack
from studio import GEAR

async def show_kit(conn, peer, token, request_id, saved_view):
    caps = ["ui.v1", "ui.apps.v1", "ui.activity.v1", "ui.instances.v1",
            "ui.tiles.v1", "ui.packs.v1"]
    async with AppSession(conn, peer, token, caps) as app:
        await publish_pack(app.exchange, "owner", GEAR)
        return await app.publish("owner", saved_view, request_id)
```

This one-shot example publishes the tab. For an interactive worker, stay in the session to call `await app.next_event()`, verify the route and revision, save an idempotent result and publish before `await app.ack(event["eventId"])`. See `run_home` in `studio.py`. The helper buffers one interleaved event and skips heartbeat replies. Personal and group apps that process route snapshots supply their own `exchange(frame)` coroutine to `publish_pack`. It must return the corresponding receipt after handling snapshots and buffering events.

Build a [version 1 pack](https://docs.peppermessenger.com/bots/v1/protocol.md#app-data-packs) with `Pack(mapping)`. Upload `pack.data` exactly as encoded and reference `pack.digest`. A permanent rejection raises `PackRejected` with a code. On transient disconnect, reconnect, renegotiate and retry from the first chunk. Never reuse a request ID for different content.

## Download the chat examples

The chat examples below use a different worker. In Bash, run these commands in an empty directory. Review the downloaded files before running the code.

```bash
(
  set -e
  base=https://docs.peppermessenger.com/bots/v1
  mkdir -p basket/fixtures basket/examples/python basket/examples/rust/src
  for file in fixtures/exchange.json examples/python/{bot.py,requirements.txt,test_bot.py} examples/rust/{Cargo.toml,Cargo.lock,src/main.rs,src/tests.rs}; do
    curl --fail --silent --show-error "$base/$file" -o "basket/$file"
  done
)
```

## Python

From the folder containing `basket`, run the [tests](https://docs.peppermessenger.com/bots/v1/examples/python/test_bot.py) with Python 3.11 or later. You’ll need an [Iroh wheel](https://pypi.org/project/iroh/2.0.0/#files) for your platform. No token is needed.

```sh
cd basket/examples/python
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest -v
```

On Windows with Git Bash, use `py` for `python3` and `.venv/Scripts/python.exe` for `.venv/bin/python`.

### Add a command

To answer `/hours`, insert these two lines just inside `def answer(text):` in [bot.py](https://docs.peppermessenger.com/bots/v1/examples/python/bot.py).

```python
    if text.strip().casefold() == "/hours":
        return "The market opens at 9 am."
```

In `basket/examples/python`, try the command locally.

```sh
.venv/bin/python -c "from bot import answer; print(answer('/hours'))"
```

> The market opens at 9 am.

Run `.venv/bin/python -m unittest -v` again to check that Basket still answers the original questions.

## Rust

Use a current stable Rust toolchain. From the folder containing `basket`, run the tests with Cargo.

```sh
cd basket/examples/rust
cargo test --locked
```

The Rust version sends the same aisle recommendation every time. To change it, edit `ANSWER` in [main.rs](https://docs.peppermessenger.com/bots/v1/examples/rust/src/main.rs). The [tests](https://docs.peppermessenger.com/bots/v1/examples/rust/src/tests.rs) compare the exact text, so update the expected replies in `basket/fixtures/exchange.json` too.

## Chat with Basket

Use the [Bash block](https://docs.peppermessenger.com/bots/v1/start.md#run-the-worker) from the setup guide to supply your bot’s credentials. Run it from the Python or Rust example directory, replacing the `.venv/bin/python bot.py` line with one command below. Stop Basket with Ctrl+C before switching modes.

| What to try | Python | Rust |
| --- | --- | --- |
| Answer messages | `.venv/bin/python bot.py` | `cargo run --locked` |
| Receive reactions | `.venv/bin/python bot.py --reactions` | `cargo run --locked -- --reactions` |
| Answer in one group | `.venv/bin/python bot.py --group-only` | `cargo run --locked -- --group-only` |
| Post one update | `.venv/bin/python bot.py --post` | `cargo run --locked -- --post` |

Start with **Answer messages** and ask Basket where to find milk. Both versions should recommend aisle three.

### Receive reactions

With `--reactions`, react to Basket’s reply, change the emoji, then remove it. The terminal shows two reactions and one removal. Basket stays quiet in the chat. If you [store feedback](https://docs.peppermessenger.com/bots/v1/protocol.md#reaction-feedback), save each change once by `eventId` before acknowledging it.

## Group messages

[Add Basket to a private test group](https://docs.peppermessenger.com/bots/v1/start.md#groups). With the regular worker running, choose Basket in the mention picker or reply to one of its messages. Basket can answer either one without permission to start a conversation.

For the two group modes below, choose **Allow updates** for that group, then **Copy destination ID**. In the Bash block, add these lines above the worker command and paste the ID when prompted.

```bash
read -rp 'Destination ID: ' PEPPER_DESTINATION_ID
export PEPPER_DESTINATION_ID
```

### Answer in one group

Start Basket with `--group-only`. Mention it in the chosen group, then ask the same question privately. Only the group gets an answer. Basket checks the event’s `destinationId`, so pasting the ID into a private message won’t change the outcome.

### Post an update

Run Basket with `--post`. Everyone in the chosen group will see “The market reopens Saturday.” Basket exits after the node confirms the post.

Try `--post` again. Both examples use the fixed request ID `market-reopening-1`, so the group should still see just one post. Restart the regular worker to answer any waiting messages.

For your own [group updates](https://docs.peppermessenger.com/bots/v1/protocol.md#group-updates), save a new request ID with each destination and message before sending. Reuse all three on retries.

## Replay the fixtures in another language

Use the [test conversations](https://docs.peppermessenger.com/bots/v1/fixtures/exchange.json) and [frame schema](https://docs.peppermessenger.com/bots/v1/schema.json) to check your own client. Each entry in `scenarios` contains one or more sessions. Open a fresh stream for each session and use the fictional token from the fixture.

1. For each `node` step, send the inner object as UTF-8 JSON followed by a newline.
2. For each `client` step, read one line from your bot and compare the parsed object with the expected value.
3. Close the stream after the last step. Keep the bot’s saved state for the next session.

Start with `dm`. Split the milk emoji across two reads, then try reading two frames at once. Both runs should produce a single reply followed by an acknowledgement.

Choose the mode from each scenario’s settings. Use `reactions` to opt in to feedback, `groupOnly` to filter replies or `destinationId` to send a post.

Next, replay `lost-reply` and `lost-post`. The bot should resend the same request after losing a receipt. For [edits and deletions](https://docs.peppermessenger.com/bots/v1/protocol.md#edit-or-delete-a-group-post), replay `postMutations` separately.
