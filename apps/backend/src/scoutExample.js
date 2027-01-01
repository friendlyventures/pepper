// Public companion to examples/bots/python/bot.py. Use a dedicated test bot.
export const scoutExample = String.raw`import asyncio
import json
import os
import secrets
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

import iroh
import bot

FEATURES = ["ui.v1", "ui.apps.v1", "ui.activity.v1"]


def page(view_id, detail=False):
    text = "Take the path by Mill Pond." if detail else "Bridge Trail is closed."
    button = dict(type="button", label="Back to trails" if detail else "Show detour",
                  actionId="back" if detail else "detour")
    view = dict(id=view_id, surface="tab", title="Trails", appOnly=True,
                fallback=text, cursor=1, blocks=[
                    dict(type="text", style="title", text="Bridge Trail"),
                    dict(type="text", text=text), button])
    return dict(type="ui", requestId=secrets.token_hex(32),
                target="owner", notify=False, view=view)


async def receive(inbox, send):
    # Leave the read in flight when the heartbeat is due.
    while True:
        read = asyncio.ensure_future(anext(inbox))
        try:
            done, _ = await asyncio.wait([read], timeout=bot.HEARTBEAT)
            async with asyncio.timeout(15):
                if not done:
                    await send.write_all(bot.encode(type="ping"))
                frame = await read
        finally:
            if not read.done():
                read.cancel()
                await asyncio.gather(read, return_exceptions=True)
        if frame.get("type") != "pong":
            return frame


async def session(conn, peer, token, db, restore):
    if conn.remote_id().to_bytes() != peer.to_bytes() or conn.alpn() != bot.ALPN:
        raise bot.StopBot("Unexpected node or protocol.")
    async with asyncio.timeout(10):
        stream = await conn.open_bi()
        send, inbox = stream.send(), bot.frames(stream.recv())
        await send.write_all(bot.encode(type="auth", token=token, capabilities=FEATURES))
        ready = await anext(inbox)
        bot.check(ready, "ready", "botId")
        if not set(FEATURES + ["ack"]).issubset(ready.get("capabilities", [])):
            raise bot.StopBot("Missing activity capabilities. Check node and access.")

    # A dedicated bot gets one demo tab. Save the exact request before sending.
    key = peer.to_bytes().hex() + ":" + ready["botId"]
    db.execute("CREATE TABLE IF NOT EXISTS demo (bot TEXT PRIMARY KEY, frame TEXT)")
    row = db.execute("SELECT frame FROM demo WHERE bot=?", (key,)).fetchone()
    if restore and not row:
        raise bot.StopBot("No saved demo for this bot.")
    request = json.loads(row[0]) if row else page("scout." + secrets.token_hex(12))
    if restore and request["type"] == "ui":
        request = dict(type="withdraw", target="owner", surface="tab",
                       viewId=request["view"]["id"], requestId=secrets.token_hex(32))

    async def publish(request):
        with db:
            db.execute("REPLACE INTO demo VALUES (?, ?)", (key, json.dumps(request)))
        async with asyncio.timeout(20):
            await send.write_all(bot.encode(**request))
            reply = await receive(inbox, send)
            # One unacknowledged event can precede the initial receipt.
            event = reply if reply.get("type") == "event" else None
            if event:
                reply = await receive(inbox, send)
            if reply.get("type") == "rejected":
                raise bot.StopBot("Publication refused. Check Scout’s access.")
            bot.check(reply, "published", requestId=request["requestId"])
            return reply["revision"], event

    revision, pending = await publish(request)
    if request["type"] == "withdraw":
        with db:
            db.execute("DELETE FROM demo WHERE bot=?", (key,))
        print("Demo removed.")
        return

    print("Open Scout in Pepper.")
    while True:
        event = pending or await receive(inbox, send)
        pending = None
        bot.check(event, "event", "eventId", "kind")
        view = request["view"]
        if event.get("owner") is not True or event.get("viewId") != view["id"]:
            raise bot.StopBot("Unrelated event. Use a dedicated test bot.")
        if event["kind"] == "action":
            # Replayed taps from a prior revision already have a result.
            if event["revision"] == revision:
                action = view["blocks"][-1]["actionId"]
                bot.check(event, "event", surface="tab", actionId=action, fields={})
                request = page(view["id"], detail=(action == "detour"))
                revision, pending = await publish(request)
                print("Page accepted at revision", revision)
        elif event["kind"] != "seen":
            raise bot.StopBot("Unexpected event.")
        await bot.command(inbox, send, "ack", "acked", eventId=event["eventId"])


async def main():
    if sys.argv[1:] not in ([], ["--restore"]):
        raise bot.StopBot("Usage: scout.py [--restore]")
    iroh.iroh_ffi.uniffi_set_default_event_loop(asyncio.get_running_loop())
    peer, token, urls, mode = bot.configuration(os.environ)
    endpoint = await iroh.Endpoint.bind(iroh.EndpointOptions(
        preset=iroh.preset_minimal(), relay_mode=mode))
    try:
        conn = await bot.connect(endpoint, peer, urls)
        try:
            with closing(sqlite3.connect(Path(__file__).with_suffix(".sqlite3"))) as db:
                await session(conn, peer, token, db, bool(sys.argv[1:]))
        finally:
            conn.close(0, b"")
    finally:
        await endpoint.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except bot.StopBot as error:
        sys.exit(str(error))
    except (iroh.IrohError, TimeoutError, ConnectionError):
        sys.exit("Connection interrupted or busy. Stop other workers and retry.")
    except KeyboardInterrupt:
        pass`;
