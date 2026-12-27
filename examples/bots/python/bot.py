"""Scout, a standalone Pepper bot using only Python and the Iroh binding."""

import argparse
import asyncio
import hashlib
import json
import os
import random
import re
import sys
from urllib.parse import urlsplit

import iroh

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


async def next_event(inbox, send):
    while True:
        # Leave the read in flight when a heartbeat is due. An event can race
        # the ping, so its pong may also arrive before a reply confirmation.
        read = asyncio.ensure_future(anext(inbox))
        try:
            done, _ = await asyncio.wait([read], timeout=HEARTBEAT)
            async with asyncio.timeout(15):
                if not done:
                    await send.write_all(encode(type="ping"))
                event = await read
        finally:
            if not read.done():
                read.cancel()
                await asyncio.gather(read, return_exceptions=True)
        if event.get("type") != "pong":
            check(event, "event", "eventId", "chatId", "senderId", "messageId", "kind")
            if event["kind"] != "reaction":
                check(event, "event", "text")
            return event


async def command(inbox, send, command_type, confirmation, **fields):
    async with asyncio.timeout(20):
        await send.write_all(encode(type=command_type, **fields))
        while (response := await anext(inbox)).get("type") == "pong":
            pass
        ids = {k: v for k, v in fields.items() if k.endswith("Id")}
        check(response, confirmation, **ids)


def answer(text):
    # Fictional trail guide. Never execute or log user-supplied content.
    if re.search(r"\bpark(?:ing)?\b", text, re.IGNORECASE):
        return "For the Pine Loop, try the small lot beside the trailhead."
    return "Try the Pine Loop. It's a 3 km walk from the trailhead."


async def post_once(inbox, send, destination):
    # This demo represents one logical update, even across process restarts.
    # A real queue must persist all three fields together before the first send.
    ids = dict(destinationId=destination, requestId="pine-loop-reopening-1")
    async with asyncio.timeout(20):
        await send.write_all(encode(type="post", text="Pine Loop reopens Saturday.", **ids))
        response = await anext(inbox)
        if response.get("type") == "event":
            # Leave the single outstanding event unacknowledged for the reply worker.
            response = await anext(inbox)
        check(response, "posted", **ids)


def accept_event(event, group_only):
    if group_only is None:
        return event["kind"] in ("dm", "mention", "reply")
    return event["kind"] in ("mention", "reply") and event.get("destinationId") == group_only


async def session(conn, peer, token, destination=None, *, group_only=None, reactions=False):
    if conn.remote_id().to_bytes() != peer.to_bytes() or conn.alpn() != ALPN:
        raise StopBot("Unexpected node or protocol.")
    async with asyncio.timeout(10):
        stream = await conn.open_bi()
        send, inbox = stream.send(), frames(stream.recv())
        options = {"capabilities": ["reactions"]} if reactions else {}
        await send.write_all(encode(type="auth", token=token, **options))
        ready = await anext(inbox)
        check(ready, "ready", "botId")
        caps = ready.get("capabilities")
        if not isinstance(caps, list) or "reply" not in caps or "ack" not in caps:
            raise StopBot("Node lacks required capabilities.")
        if reactions and "reactions" not in caps:
            raise StopBot("Node lacks reaction support.")
    if destination is not None:
        if "post" not in caps:
            raise StopBot("Node lacks group posting support.")
        await post_once(inbox, send, destination)
        return
    while True:
        event = await next_event(inbox, send)
        key = event["eventId"]
        if event["kind"] == "reaction":
            if not reactions or any(k not in event or
                                    (event[k] is not None and not isinstance(event[k], str))
                                    for k in ("emoji", "previousEmoji")):
                raise StopBot("Unexpected feedback.")
            # Save feedback idempotently by eventId here before acknowledging.
            print("Reaction removed." if event["emoji"] is None else "Reaction received.")
        elif accept_event(event, group_only) and event["text"].strip():
            # Reuse the same key even across a restart after a lost confirmation.
            request = hashlib.sha256(key.encode()).hexdigest()
            reply = answer(event["text"])
            if not reply.strip() or len(reply.encode()) > 4000:
                raise StopBot("Reply must be nonblank and fit in 4,000 bytes.")
            await command(inbox, send, "reply", "replied", eventId=key,
                          requestId=request, text=reply)
        await command(inbox, send, "ack", "acked", eventId=key)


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


async def main():
    parser = argparse.ArgumentParser(allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--post", action="store_true", help="Send one demo group update and exit")
    mode.add_argument("--group-only", action="store_true", help="Reply only in the configured group")
    mode.add_argument("--reactions", action="store_true", help="Also acknowledge reaction feedback")
    args = parser.parse_args()
    destination = None
    if args.post or args.group_only:
        destination = os.environ.get("PEPPER_DESTINATION_ID", "")
        if not re.fullmatch("cng_[0-9a-f]{32}", destination):
            raise StopBot("Check PEPPER_DESTINATION_ID.")
    iroh.iroh_ffi.uniffi_set_default_event_loop(asyncio.get_running_loop())
    peer, token, urls, mode = configuration(os.environ)
    # The minimal preset leaves public address discovery off.
    endpoint = await iroh.Endpoint.bind(iroh.EndpointOptions(
        preset=iroh.preset_minimal(), relay_mode=mode))
    try:
        delay = 1
        while True:
            try:
                conn = await connect(endpoint, peer, urls)
                started = asyncio.get_running_loop().time()
                try:
                    await session(conn, peer, token, destination if args.post else None,
                                  group_only=destination if args.group_only else None,
                                  reactions=args.reactions)
                    print("Group update committed.")
                    return
                finally:
                    conn.close(0, b"")
                    if asyncio.get_running_loop().time() - started > 60:
                        delay = 1
            except (iroh.IrohError, ConnectionError, TimeoutError):
                pass
            print("Connection interrupted or busy. Retrying.", file=sys.stderr)
            await asyncio.sleep(random.uniform(delay / 2, delay))
            delay = min(delay * 2, 60)
    finally:
        await endpoint.close()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except StopBot as error:
        sys.exit(str(error))
    except iroh.IrohError:
        sys.exit("Iroh setup failed.")
    except KeyboardInterrupt:
        pass
