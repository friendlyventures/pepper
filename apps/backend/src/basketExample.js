// Single-file download. The source shown in the guide comes from the same string.
export const basketExample = String.raw`"""Basket. Run with Python 3.11+ and iroh==2.0.0 with a dedicated test identity."""

import asyncio
import json
import os
import re
import secrets
import sqlite3
import sys
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

import iroh

FEATURES = ["ui.v1", "ui.apps.v1", "ui.activity.v1", "ui.personal.v1"]
START = ["Milk", "Eggs", "Bread"]


def initial():
    return [[name, False] for name in START]


def page(target, view_id, items, hint=""):
    left = sum(not done for name, done in items)
    summary = f"{left} left · {len(items) - left} in basket"
    blocks = [dict(type="text", style="title", text=summary)]
    for i, (name, done) in enumerate(items):
        blocks.append(dict(type="button", label=("✓ " if done else "○ ") + name,
                           actionId=f"toggle.{i}"))
    sheet = [dict(type="text", text=hint or "Add up to 20 items."),
             dict(type="input", id="item", label="Item", required=True),
             dict(type="button", label="Add", actionId="add")]
    menu = [dict(label="Add item", blocks=sheet),
            dict(label="Reset list", actionId="reset", confirm="Restore the starter list?")]
    view = dict(id=view_id, surface="tab", title="Basket", appOnly=True,
                fallback=summary, blocks=blocks, menu=menu)
    return dict(type="ui", requestId=secrets.token_hex(32),
                target=target, notify=False, view=view)


def change(items, action, fields):
    if action == "add" and isinstance(fields, dict) and set(fields) == {"item"}:
        name = fields["item"]
        if not isinstance(name, str):
            return None
        name = name.strip()
        if not name.isprintable() or not 1 <= len(name.encode()) <= 96:
            return items, "Use 1 to 96 bytes of printable text."
        if len(items) >= 20:
            return items, "List full. Reset the list to start again."
        return items + [[name, False]], "Item added. Close this sheet to see the list."
    if fields != {}:
        return None
    if action == "reset":
        return initial(), ""
    for i, (name, done) in enumerate(items):
        if action == f"toggle.{i}":
            updated = items.copy()
            updated[i] = [name, not done]
            return updated, ""
    return None


def demo():
    items, _ = change(initial(), "toggle.0", {})
    items, _ = change(items, "add", {"item": "Lemons"})
    request = page("cnp_" + "0" * 32, "basket", items)
    print(encode(**request).decode().strip())
    print(request["view"]["fallback"])


ALPN = b"pepper/bot/1"
DEFAULT_RELAYS = [
    "https://use1-1.relay.n0.iroh.link./",
    "https://usw1-1.relay.n0.iroh.link./",
]
MAX_FRAME = 65536
HEARTBEAT = 15


class StopBot(Exception):
    """Only include safe, locally defined messages here."""


def relay_urls(override):
    if override is None:
        return DEFAULT_RELAYS
    urls = [item.strip() for item in override.split(",")]
    for url in urls:
        try:
            parts = urlsplit(url)
            if (parts.scheme != "https" or not parts.hostname or parts.port == 0
                    or parts.username is not None or parts.netloc.endswith(":")
                    or re.search(r"[\s\x00-\x1f\x7f\\?#]", url)
                    or re.search(r"%(?![0-9a-fA-F]{2})", url)):
                raise ValueError
            # Reject malformed authorities that urlsplit accepts, e.g. [::1]x.
            host = parts.hostname
            if ":" in host:
                host = f"[{host}]"
            elif not all(re.fullmatch(r"[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", label)
                         for label in host.removesuffix(".").encode("idna").decode().split(".")):
                raise ValueError
            if parts.port is not None:
                host += f":{parts.port}"
            if parts.netloc.lower() != host or "%" in host:
                raise ValueError
        except ValueError:
            raise StopBot("Check PEPPER_RELAY_URLS.") from None
    return urls


def configuration(env):
    node = env.get("PEPPER_NODE_ID", "")
    token = env.get("PEPPER_BOT_TOKEN", "")
    if not re.fullmatch("[0-9a-f]{64}", node):
        raise StopBot("Check PEPPER_NODE_ID.")
    if not token:
        raise StopBot("Check PEPPER_BOT_TOKEN.")
    encode(type="auth", token=token)  # Reject overlong credentials before connecting.
    try:
        peer = iroh.EndpointId.from_string(node)
    except iroh.IrohError:
        raise StopBot("Invalid PEPPER_NODE_ID.") from None
    urls = relay_urls(env.get("PEPPER_RELAY_URLS"))
    try:
        mode = iroh.RelayMode.custom_from_urls(urls)
    except iroh.IrohError:
        raise StopBot("Invalid PEPPER_RELAY_URLS.") from None
    return peer, token, urls, mode


def encode(**fields):
    try:
        data = json.dumps(fields, separators=(",", ":"), ensure_ascii=False).encode()
    except UnicodeError:
        raise StopBot("Invalid UTF-8.") from None
    if len(data) > MAX_FRAME:
        raise StopBot("Oversized frame.")
    return data + b"\n"


async def frames(recv):
    """Handle arbitrary QUIC read boundaries and bound memory per frame."""
    buf = bytearray()
    while chunk := await recv.read(8192):
        buf.extend(chunk)
        while (end := buf.find(b"\n")) >= 0:
            if end > MAX_FRAME:
                raise StopBot("Oversized frame.")
            try:
                obj = json.loads(buf[:end].decode("utf-8"))
            except (ValueError, RecursionError):
                raise StopBot("Invalid frame.") from None
            del buf[:end + 1]
            if not isinstance(obj, dict):
                raise StopBot("Expected an object.")
            yield obj
        if len(buf) > MAX_FRAME:
            raise StopBot("Oversized frame.")
    raise ConnectionError  # Reconnect. Never process an unterminated frame.


def check(frame, expected, *required, **match):
    if frame.get("type") == "error":
        code = frame.get("code")
        if code in ("busy", "unavailable"):
            raise ConnectionError
        if code == "unauthorized":
            raise StopBot("Bot token rejected or revoked.")
        raise StopBot("Node rejected the request. Check permissions and protocol.")
    if (frame.get("type") != expected
            or not all(isinstance(frame.get(k), str) and frame[k] for k in required)
            or any(frame.get(k) != v for k, v in match.items())):
        raise StopBot("Unexpected response.")


async def connect(endpoint, peer, urls):
    # This binding takes one relay hint per dial. Try them in order.
    for url in urls:
        addr = iroh.EndpointAddr(peer, url, [])
        try:
            async with asyncio.timeout(15):
                return await endpoint.connect(addr, ALPN)
        except (iroh.IrohError, TimeoutError):
            continue
    raise ConnectionError


async def receive(inbox, send):
    # Leave the read in flight when the heartbeat is due.
    while True:
        read = asyncio.ensure_future(anext(inbox))
        try:
            done, _ = await asyncio.wait([read], timeout=HEARTBEAT)
            async with asyncio.timeout(15):
                if not done:
                    await send.write_all(encode(type="ping"))
                frame = await read
        finally:
            if not read.done():
                read.cancel()
                await asyncio.gather(read, return_exceptions=True)
        if frame.get("type") != "pong":
            return frame


async def session(conn, peer, token, db, restore):
    if conn.remote_id().to_bytes() != peer.to_bytes() or conn.alpn() != ALPN:
        raise StopBot("Unexpected node or protocol.")
    async with asyncio.timeout(10):
        stream = await conn.open_bi()
        send, inbox = stream.send(), frames(stream.recv())
        await send.write_all(encode(type="auth", token=token, capabilities=FEATURES))
        ready = await anext(inbox)
        check(ready, "ready", "botId")
        if not set(FEATURES + ["ack"]).issubset(ready.get("capabilities", [])):
            raise StopBot("Missing activity capabilities. Check node and access.")

    # Store one last publication per account, including its exact retry key.
    host = (peer.to_bytes().hex(), ready["botId"])
    db.execute("""CREATE TABLE IF NOT EXISTS pages (
        node TEXT, bot TEXT, sender TEXT, state TEXT,
        PRIMARY KEY (node, bot, sender))""")
    accounts = {}
    live = {}
    pending = None

    def snapshot(frame):
        check(frame, "accounts")
        accounts.clear()
        for item in frame["accounts"]:
            accounts[item["senderId"]] = item
        # Discard removed and replaced routes, including their revisions.
        for sender, (request, _, _) in list(live.items()):
            if request["target"] != accounts.get(sender, {}).get("target"):
                del live[sender]

    async def command(request):
        # Snapshots can arrive at any time. Keep at most one event pending.
        nonlocal pending
        async with asyncio.timeout(20):
            await send.write_all(encode(**request))
            while True:
                reply = await receive(inbox, send)
                if reply.get("type") == "accounts":
                    snapshot(reply)
                elif reply.get("type") == "event" and pending is None:
                    pending = reply
                else:
                    return reply

    async def publish(sender, request, items):
        key = (*host, sender)
        with db:
            db.execute("REPLACE INTO pages VALUES (?, ?, ?, ?)", (*key, json.dumps([request, items])))
        reply = await command(request)
        if reply.get("type") == "rejected":
            check(reply, "rejected", requestId=request["requestId"])
            if reply["code"] == "forbidden" and request["target"] != accounts.get(sender, {}).get("target"):
                return  # Revoked while in flight.
            raise StopBot("Publication refused. Check access and reconnect.")
        check(reply, "published", requestId=request["requestId"])
        if request["type"] == "withdraw":
            with db:
                db.execute("DELETE FROM pages WHERE node=? AND bot=? AND sender=?", key)
        elif request["target"] == accounts.get(sender, {}).get("target"):
            live[sender] = (request, items, reply["revision"])

    def saved(sender):
        row = db.execute("SELECT state FROM pages WHERE node=? AND bot=? AND sender=?",
                         (*host, sender)).fetchone()
        if not row:
            return None, initial()
        request, items = json.loads(row[0])
        # Keep the shopper's list across a regrant, never reuse the old route.
        if request["target"] != accounts[sender]["target"]:
            request = None
        return request, items

    async with asyncio.timeout(10):
        snapshot(await receive(inbox, send))
    if restore:
        for sender in list(accounts):
            if sender not in accounts:
                continue
            request, items = saved(sender)
            if not request:
                continue
            if request["type"] == "ui":
                request = dict(type="withdraw", target=request["target"], surface="tab",
                               viewId=request["view"]["id"], requestId=secrets.token_hex(32))
            await publish(sender, request, items)
        print("Finished restoring saved tabs with active access.")
        return

    print("Open Basket in Pepper.")
    while True:
        # Recheck after each receipt. Even two accounts on the same host
        # have independent pages, request IDs and revisions.
        missing = next((s for s in accounts if s not in live), None)
        if missing is not None:
            request, items = saved(missing)
            if request and request["type"] == "withdraw":
                raise StopBot("Finish --restore before restarting.")
            if not request:
                request = page(accounts[missing]["target"], "basket." + secrets.token_hex(12), items)
            await publish(missing, request, items)
            continue

        event = pending or await receive(inbox, send)
        pending = None
        if event.get("type") == "accounts":
            snapshot(event)
            continue
        check(event, "event", "eventId", "kind")
        sender = event.get("senderId")
        account = accounts.get(sender)
        if (account and event.get("target") == account["target"]
                and event.get("owner") is account["owner"] and event["kind"] == "action"):
            request, items, revision = live[sender]
            view = request["view"]
            # A repeated tap on an obsolete revision has already been handled.
            if event.get("viewId") == view["id"] and event["revision"] == revision:
                if event.get("surface") == "tab":
                    result = change(items, event["actionId"], event.get("fields"))
                    if result is not None:
                        updated, hint = result
                        await publish(sender, page(account["target"], view["id"], updated, hint), updated)
        # This dedicated demo ignores DMs, progress and stale actions.
        receipt = await command(dict(type="ack", eventId=event["eventId"]))
        check(receipt, "acked", eventId=event["eventId"])


async def main():
    if sys.argv[1:] == ["--demo"]:
        demo()
        return
    if sys.argv[1:] not in ([], ["--restore"]):
        raise StopBot("Usage: basket.py [--demo | --restore]")
    os.umask(0o077)
    iroh.iroh_ffi.uniffi_set_default_event_loop(asyncio.get_running_loop())
    peer, token, urls, mode = configuration(os.environ)
    endpoint = await iroh.Endpoint.bind(iroh.EndpointOptions(
        preset=iroh.preset_minimal(), relay_mode=mode))
    try:
        conn = await connect(endpoint, peer, urls)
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
    except StopBot as error:
        sys.exit(str(error))
    except (iroh.IrohError, TimeoutError, ConnectionError):
        sys.exit("Connection interrupted or busy. Stop other workers and retry.")
    except KeyboardInterrupt:
        pass`;
