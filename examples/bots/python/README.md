# Pepper Apps in Python

Use Python 3.11 or later. Run the offline examples from this directory with only the standard library.

```sh
python3 studio.py home
python3 studio.py home-active
python3 studio.py gear
python3 studio.py gear-pack > kit.json
python3 -m unittest test_pepper_ui
```

[studio.py](studio.py) builds an animated room dashboard and a two-camera gear collection with [pepper_ui.py](pepper_ui.py). The JSON fixtures live under [docs/bots/v1/fixtures](../../../docs/bots/v1/fixtures). Compare the saved states and test a new component before connecting a worker.

For a live simulator of the room controls, install the dependencies below and configure a dedicated owner-only test bot as described under **Connect Basket**. Enable direct messages and owner alerts. Run `python3 bot.py --home "$HOME/scene.sqlite"` from this directory. This mode acknowledges other events without replying and controls no actual hardware. Keep the SQLite file in private storage outside source control. Use one worker per token.

See the [SDK guide](https://docs.peppermessenger.com/bots/v1/examples.md#native-dashboard-in-python) for state handling, packing search data and publishing a view.

## Chat example

Basket gives short answers about a fictional grocery store. It uses the [Iroh Python binding](https://pypi.org/project/iroh/2.0.0/) directly. You only need Python 3.11 or newer on a platform with an Iroh wheel.

## Run the checks

From this directory in a fresh virtual environment, run

```sh
python -m pip install -r requirements.txt
python -m unittest -v
```

The tests use disposable Iroh endpoints over loopback with public discovery and relays disabled. They replay the [v1 exchange](https://docs.peppermessenger.com/bots/v1/fixtures/exchange.json) and check for matching replies, retries, acknowledgements and errors. The repository includes this fixture. If you downloaded the example separately, save it as `../../fixtures/exchange.json` relative to this directory.

The tests do not need a token or a running Pepper node. They check relay configuration locally. Test reachability on the deployment network separately.

## Connect Basket

Follow the [bot guide](https://docs.peppermessenger.com/bots/v1/start.md) to create and assign a bot on your home node. Give the running process its trusted `PEPPER_NODE_ID` and inject `PEPPER_BOT_TOKEN` from your secret store. Set `PEPPER_RELAY_URLS` only if the node supplies an override. It replaces the entire default set. Keep the token out of shell history and logs.

Run `python bot.py` as a single process. Send Basket a direct message asking where to find milk. In an approved group, mention Basket using the member picker or reply to Basket’s message. The node decides which messages Basket may receive. The program never requests history or a roster.

Iroh authenticates the node before Basket sends its token. The program tries one relay hint per dial in configuration order and lets Iroh establish a direct path. It backs off after temporary failures. A rejected token or denied request stops the process for operator review.

## Optional reaction feedback

Run `python bot.py --reactions` on an updated test node. React to one of Basket’s messages, change the emoji and remove it. Basket prints a status and acknowledges each change without replying. To store feedback, follow the [reaction protocol](https://docs.peppermessenger.com/bots/v1/protocol.md#reaction-feedback) and save the change once per `eventId` before acknowledging.

## Optional group filter

By default, Basket handles any delivered direct message, mention or reply. To restrict replies to a single group with posting permission, set `PEPPER_DESTINATION_ID` from the bot page and run `python bot.py --group-only`. Basket answers only mentions and replies whose top-level `destinationId` matches that setting exactly. It acknowledges everything else without acting, even when somebody pastes the configured ID into a message.

## Optional group update

For a disposable bot, follow [group setup](https://docs.peppermessenger.com/bots/v1/start.md) before the first connection. Set `PEPPER_DESTINATION_ID` from the approved group. With no other worker running, run `python bot.py --post`. Basket posts “The market reopens Saturday.” and exits when both receipt IDs match. Repeating the command retries the same update. The sample uses a fixed request ID, so use a new request ID for any new update. In production, store each request ID with its original destination and text before sending. Never redirect a rejected post.

## Customize replies

To customize Basket, edit `answer` in `bot.py`. Keep replies nonempty and at most 4,000 bytes in UTF-8. Basket reuses a deterministic request ID if delivery is interrupted. This protects the chat reply from duplication. If your handler changes external state, make that operation independently idempotent.
