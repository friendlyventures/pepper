# Bot examples

Teach Scout, a hiking bot, to answer a new question, collect reactions or post a trail update. Try the examples locally before connecting to Pepper.

[Download Scout for Python and Rust](https://docs.peppermessenger.com/bots/v1/trail-guide.zip). If you already have the files from [your first bot](https://docs.peppermessenger.com/bots/v1/start.md#your-first-bot), skip the download and go straight to [adding a command](#add-a-command).

```sh
unzip trail-guide.zip -d scout
```

## Personal app example

The ZIP contains chat examples. To try a private page instead, follow [Run the app](https://peppermessenger.com/bots/apps#run) with the unchanged Python helper from the ZIP. Use a dedicated bot and test accounts. Scout opens a Trails page for **every eligible account** and ignores unrelated messages.

Try **Show detour** on one account. Open the same account on another device to see the detour, then check that a second account still sees the trail list. Stop Scout with Ctrl+C and run it with `--restore` before changing permissions. This removes its saved active demo tabs. For the wire exchange, see [Personal apps](https://docs.peppermessenger.com/bots/v1/protocol.html#personal-apps).

## Python

From the folder containing `scout`, run the [tests](https://docs.peppermessenger.com/bots/v1/examples/python/test_bot.py) with Python 3.11 or later. You’ll need an [Iroh wheel](https://pypi.org/project/iroh/2.0.0/#files) for your platform. No token is needed.

```sh
cd scout/examples/python
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m unittest -v
```

On Windows with Git Bash, use `py` for `python3` and `.venv/Scripts/python.exe` for `.venv/bin/python`.

### Add a command

To answer `/distance`, insert these two lines just inside `def answer(text):` in [bot.py](https://docs.peppermessenger.com/bots/v1/examples/python/bot.py).

```python
    if text.strip().casefold() == "/distance":
        return "Pine Loop is 3 km round trip."
```

In `scout/examples/python`, try the command locally.

```sh
.venv/bin/python -c "from bot import answer; print(answer('/distance'))"
```

> Pine Loop is 3 km round trip.

Run `.venv/bin/python -m unittest -v` again to check that Scout still answers the original questions.

## Rust

Use a current stable Rust toolchain. From the folder containing `scout`, run the tests with Cargo.

```sh
cd scout/examples/rust
cargo test --locked
```

The Rust version sends the same trail recommendation every time. To change it, edit `ANSWER` in [main.rs](https://docs.peppermessenger.com/bots/v1/examples/rust/src/main.rs). The [tests](https://docs.peppermessenger.com/bots/v1/examples/rust/src/tests.rs) compare the exact text, so update the expected replies in `scout/fixtures/exchange.json` too.

## Chat with Scout

Use the [Bash block](https://docs.peppermessenger.com/bots/v1/start.md#run-the-worker) from the setup guide to supply your bot’s credentials. Run it from the Python or Rust example directory, replacing the `.venv/bin/python bot.py` line with one command below. Stop Scout with Ctrl+C before switching modes.

| What to try | Python | Rust |
| --- | --- | --- |
| Answer messages | `.venv/bin/python bot.py` | `cargo run --locked` |
| Receive reactions | `.venv/bin/python bot.py --reactions` | `cargo run --locked -- --reactions` |
| Answer in one group | `.venv/bin/python bot.py --group-only` | `cargo run --locked -- --group-only` |
| Post one update | `.venv/bin/python bot.py --post` | `cargo run --locked -- --post` |

Start with **Answer messages** and ask Scout for a short walk. Both versions should recommend the Pine Loop.

### Receive reactions

With `--reactions`, react to Scout’s reply, change the emoji, then remove it. The terminal shows two reactions and one removal. Scout stays quiet in the chat. If you [store feedback](https://docs.peppermessenger.com/bots/v1/protocol.md#reaction-feedback), save each change once by `eventId` before acknowledging it.

## Group messages

[Add Scout to a private test group](https://docs.peppermessenger.com/bots/v1/start.md#groups). With the regular worker running, choose Scout in the mention picker or reply to one of its messages. Scout can answer either one without permission to start a conversation.

For the two group modes below, choose **Allow updates** for that group, then **Copy destination ID**. In the Bash block, add these lines above the worker command and paste the ID when prompted.

```bash
read -rp 'Destination ID: ' PEPPER_DESTINATION_ID
export PEPPER_DESTINATION_ID
```

### Answer in one group

Start Scout with `--group-only`. Mention it in the chosen group, then ask the same question privately. Only the group gets an answer. Scout checks the event’s `destinationId`, so pasting the ID into a private message won’t change the outcome.

### Post an update

Run Scout with `--post`. Everyone in the chosen group will see “Pine Loop reopens Saturday.” Scout exits after the node confirms the post.

Try `--post` again. Both examples use the fixed request ID `pine-loop-reopening-1`, so the group should still see just one post. Restart the regular worker to answer any waiting messages.

For your own [group updates](https://docs.peppermessenger.com/bots/v1/protocol.md#group-updates), save a new request ID with each destination and message before sending. Reuse all three on retries.

## Replay the fixtures in another language

Use the [test conversations](https://docs.peppermessenger.com/bots/v1/fixtures/exchange.json) and [frame schema](https://docs.peppermessenger.com/bots/v1/schema.json) to check your own client. Each entry in `scenarios` contains one or more sessions. Open a fresh stream for each session and use the fictional token from the fixture.

1. For each `node` step, send the inner object as UTF-8 JSON followed by a newline.
2. For each `client` step, read one line from your bot and compare the parsed object with the expected value.
3. Close the stream after the last step. Keep the bot’s saved state for the next session.

Start with `dm`. Split the tree emoji across two reads, then try reading two frames at once. Both runs should produce a single reply followed by an acknowledgement.

Choose the mode from each scenario’s settings. Use `reactions` to opt in to feedback, `groupOnly` to filter replies or `destinationId` to send a post.

Next, replay `lost-reply` and `lost-post`. The bot should resend the same request after losing a receipt. For [edits and deletions](https://docs.peppermessenger.com/bots/v1/protocol.md#edit-or-delete-a-group-post), replay `postMutations` separately.
