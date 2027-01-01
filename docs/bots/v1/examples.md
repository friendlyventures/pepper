# Bot examples

Run Basket as a private shopping list, or try its chat examples to answer questions, collect reactions and post market updates. Try the examples locally before connecting to Pepper.

## Personal app example

Use the [app download and setup instructions](https://peppermessenger.com/bots/apps#run) for a private shopping list. Use a dedicated bot and test accounts. Basket opens a list for **every eligible account** and ignores chat messages.

Check off **Milk** on one account. Open a paired device to see the change. A second account still needs milk. Stop Basket with Ctrl+C and use the [restore instructions](https://peppermessenger.com/bots/apps#run) before changing permissions. See [Personal apps](https://docs.peppermessenger.com/bots/v1/protocol.html#personal-apps) for the wire exchange.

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
