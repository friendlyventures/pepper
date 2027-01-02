# Bot examples

Run Basket as a private shopping list, or try its chat examples to answer questions, collect reactions and post market updates. Try the examples locally before connecting to Pepper.

## Personal app example

Use the [app download and setup instructions](https://peppermessenger.com/bots/apps#run) for a private shopping list. Use a dedicated bot and test accounts. Basket opens a list for **every eligible account** and ignores chat messages.

Check off **Milk** on one account. Open a paired device to see the change. A second account still needs milk. Stop Basket with Ctrl+C and use the [restore instructions](https://peppermessenger.com/bots/apps#run) before changing permissions. See [Personal apps](https://docs.peppermessenger.com/bots/v1/protocol.html#personal-apps) for the wire exchange.

## Native collections in Python

A film crew can pack equipment together in a Pepper tab. Tapping **Camera** moves it to **Packed**. Another tap brings it back and offers a quick way to change the count. A long press opens the full editor. The crew can also search for equipment and add items without leaving the tab.

Save [pepper_ui.py](https://github.com/friendlyventures/pepper/blob/main/examples/bots/python/pepper_ui.py) and the following `pack.py` in the same directory. Run `python3 pack.py` with Python 3.11 or later. It prints two versions of the tab locally. You don’t need a token or a running node.

```python
import json
from pepper_ui import Collection, Edit, Option, Search, Shelf, Tile


def gear(key, name, count, packed):
    action = "unpack" if packed else "pack"
    return Tile(
        f"{action}.{key}", name, detail=f"× {count}", checked=packed,
        edit=Edit(f"count.{key}", title=f"Edit {name}", field="quantity",
                  label="Quantity", value=str(count)),
    )


def kit(packed):
    camera = gear("c7", "Camera", 2, packed)
    return Collection(
        Search("quantity.v1.gear", "add", field="item", placeholder="Find or add gear",
               options=[Option("Microphone", aliases=["mic"]), Option("Tripod")]),
        primary=[] if packed else [camera],
        secondary=[camera] if packed else [],
        secondary_caption="Packed",
        shelves=[Shelf("Lighting", [Tile("add.lamp", "Lamp")])],
        empty_hint="Search below to start packing.",
    ).tab("kit", "Shoot kit", "Camera packed" if packed else "Pack the camera")


for packed in (False, True):
    print(json.dumps(kit(packed), ensure_ascii=False))
```

The first view gives Camera the action ID `move.v1.secondary.pack.c7`. The second gives it `move.v1.primary.unpack.c7`. The view keeps its `kit` ID. A client can [preview the move](https://docs.peppermessenger.com/bots/v1/protocol.md#instant-tile-moves) while your worker saves the change. Confirming a search sends `add` with an `item` field. Typing alone stays on the device.

`quantity.v1.gear` enables [quick quantity choices](https://docs.peppermessenger.com/bots/v1/protocol.md#quick-quantity-choices) with the crew’s own catalog. When someone unpacks **Camera**, publish `kit(False)` again. Keep the label **Camera** and detail **× 2** unchanged across the move. Once that update arrives, the person who restored the tile can choose **3** without reopening search. The chip and the full editor both send `count.c7` with `{"quantity":"3"}` for that choice. Dismissing the controls leaves the count at two.

To connect the view to your app, [negotiate capabilities](https://docs.peppermessenger.com/bots/v1/protocol.md#connect) for your destination plus `ui.v1`, `ui.apps.v1`, `ui.activity.v1`, `ui.tiles.v1` and `ui.instances.v1`. Check the reply on every connection. Use the dictionary returned by `tab()` as the `view` of a [UI publication](https://docs.peppermessenger.com/bots/v1/protocol.md#publishing-an-interface). Keep a text fallback for older clients.

In a live worker, derive the tiles from saved state. Check the full action ID, destination, sender, revision and fields before applying a change. Deduplicate by `eventId`, persist the result, and publish the updated view to the same audience. Keep identities stable when reordering tiles. Change the action ID when the operation or the item changes.

`tab()` checks for duplicate actions, invalid control fields and excessive size. To add a menu or manage your own view budget, call `blocks()` instead and check the final view against the [protocol limits](https://docs.peppermessenger.com/bots/v1/protocol.md#building-a-view). Empty shelves and grids disappear automatically. The empty hint appears when both grids are empty.

### Quick quantities

The [grocery catalog](https://docs.peppermessenger.com/bots/v1/protocol.md#local-search-and-entry) includes the same quantity controls. Someone adding rice can choose **2 kg** right in search. Use the same Python module to render the updated tab after the worker adds rice.

```python
from pepper_ui import Collection, Edit, Option, Search, Tile

search = Search("catalog.grocery.v1.pantry", "add", field="item",
                placeholder="Find or add", options=[Option("Rice"), Option("Beans")])
amount = Edit("amount.r7", field="quantity", title="Edit rice",
              label="Quantity", value="1 kg")
rice = Tile("pack.r7", "Rice", detail="1 kg", checked=False, edit=amount)
view = Collection(search, primary=[rice]).tab("pantry", "Pantry", "Rice · 1 kg")
```

The client reads `tile.edit.prompt.field` and `value` to offer chips. Choosing **2 kg** invokes `amount.r7` with `{"quantity":"2 kg"}`. Validate that value, save it and refresh the tile’s detail and prompt together. If two active tiles match or the amount includes a note, use the regular editor instead.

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
