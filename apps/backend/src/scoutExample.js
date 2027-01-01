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

FEATURES = ["ui.v1", "ui.apps.v1", "ui.activity.v1", "ui.personal.v1"]


def page(target, view_id, detail=False):
    text = "Take the path by Mill Pond." if detail else "Bridge Trail is closed."
    button = dict(type="button", label="Back to trails" if detail else "Show detour",
                  actionId="back" if detail else "detour")
    view = dict(id=view_id, surface="tab", title="Trails", appOnly=True,
                fallback=text, cursor=1, blocks=[
                    dict(type="text", style="title", text="Bridge Trail"),
                    dict(type="text", text=text), button])
    return dict(type="ui", requestId=secrets.token_hex(32),
                target=target, notify=False, view=view)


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

    # Store one last publication per account, including its exact retry key.
    host = (peer.to_bytes().hex(), ready["botId"])
    db.execute("""CREATE TABLE IF NOT EXISTS pages (
        node TEXT, bot TEXT, sender TEXT, frame TEXT,
        PRIMARY KEY (node, bot, sender))""")
    accounts = {}
    live = {}
    pending = None

    def snapshot(frame):
        bot.check(frame, "accounts")
        accounts.clear()
        for item in frame["accounts"]:
            accounts[item["senderId"]] = item
        # Discard removed and replaced routes, including their revisions.
        for sender, (request, _) in list(live.items()):
            if request["target"] != accounts.get(sender, {}).get("target"):
                del live[sender]

    async def command(request):
        # Snapshots can arrive at any time. Keep at most one event pending.
        nonlocal pending
        async with asyncio.timeout(20):
            await send.write_all(bot.encode(**request))
            while True:
                reply = await receive(inbox, send)
                if reply.get("type") == "accounts":
                    snapshot(reply)
                elif reply.get("type") == "event" and pending is None:
                    pending = reply
                else:
                    return reply

    async def publish(sender, request):
        key = (*host, sender)
        with db:
            db.execute("REPLACE INTO pages VALUES (?, ?, ?, ?)", (*key, json.dumps(request)))
        reply = await command(request)
        if reply.get("type") == "rejected":
            bot.check(reply, "rejected", requestId=request["requestId"])
            if reply["code"] == "forbidden" and request["target"] != accounts.get(sender, {}).get("target"):
                return  # Revoked while in flight.
            raise bot.StopBot("Publication refused. Check access and reconnect.")
        bot.check(reply, "published", requestId=request["requestId"])
        if request["type"] == "withdraw":
            with db:
                db.execute("DELETE FROM pages WHERE node=? AND bot=? AND sender=?", key)
        elif request["target"] == accounts.get(sender, {}).get("target"):
            live[sender] = (request, reply["revision"])

    def saved(sender):
        row = db.execute("SELECT frame FROM pages WHERE node=? AND bot=? AND sender=?",
                         (*host, sender)).fetchone()
        if row:
            saved_request = json.loads(row[0])
            account = accounts[sender]
            if saved_request["target"] == account["target"]:
                return saved_request
            # A pending withdrawal from the owner-only version may already
            # have succeeded. Retry its exact request to recover the receipt.
            if (account["owner"] and saved_request["type"] == "withdraw"
                    and saved_request["target"] == "owner"):
                return saved_request

    async with asyncio.timeout(10):
        snapshot(await receive(inbox, send))
    # Upgrade only this node's authenticated owner, keeping the same tab ID.
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='demo'").fetchone():
        old_key = ":".join(host)
        old = db.execute("SELECT frame FROM demo WHERE bot=?", (old_key,)).fetchone()
        if old:
            owner = next((a for a in accounts.values() if a["owner"]), None)
            if not owner:
                raise bot.StopBot("Restore owner access to upgrade the saved tab.")
            request = json.loads(old[0])
            if request["type"] == "ui":
                request.update(target=owner["target"], requestId=secrets.token_hex(32))
            with db:
                db.execute("INSERT INTO pages VALUES (?, ?, ?, ?)",
                           (*host, owner["senderId"], json.dumps(request)))
                db.execute("DELETE FROM demo WHERE bot=?", (old_key,))
    if restore:
        for sender in list(accounts):
            if sender not in accounts or not (request := saved(sender)):
                continue
            if request["type"] == "ui":
                request = dict(type="withdraw", target=request["target"], surface="tab",
                               viewId=request["view"]["id"], requestId=secrets.token_hex(32))
            await publish(sender, request)
        print("Finished restoring saved tabs with active access.")
        return

    print("Open Scout in Pepper.")
    while True:
        # Recheck after each receipt. Even two accounts on the same host
        # have independent pages, request IDs and revisions.
        missing = next((s for s in accounts if s not in live), None)
        if missing is not None:
            request = saved(missing)
            if request and request["type"] == "withdraw":
                raise bot.StopBot("Finish --restore before restarting.")
            if not request:
                request = page(accounts[missing]["target"], "scout." + secrets.token_hex(12))
            await publish(missing, request)
            continue

        event = pending or await receive(inbox, send)
        pending = None
        if event.get("type") == "accounts":
            snapshot(event)
            continue
        bot.check(event, "event", "eventId", "kind")
        sender = event.get("senderId")
        account = accounts.get(sender)
        if (account and event.get("target") == account["target"]
                and event.get("owner") is account["owner"] and event["kind"] == "action"):
            request, revision = live[sender]
            view = request["view"]
            # A repeated tap on an obsolete revision has already been handled.
            if event.get("viewId") == view["id"] and event["revision"] == revision:
                action = view["blocks"][-1]["actionId"]
                bot.check(event, "event", surface="tab", actionId=action, fields={})
                await publish(sender, page(account["target"], view["id"], action == "detour"))
        # This dedicated demo ignores DMs, progress and stale actions.
        receipt = await command(dict(type="ack", eventId=event["eventId"]))
        bot.check(receipt, "acked", eventId=event["eventId"])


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
