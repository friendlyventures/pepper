"""Replay the published v1 transcripts through real Iroh loopback streams."""

import asyncio
import json
from pathlib import Path
import unittest
from unittest.mock import AsyncMock, Mock, patch

import iroh

import bot

HERE = Path(__file__).resolve().parent
FIXTURE = HERE.parents[2] / "docs/bots/v1/fixtures/exchange.json"
if not FIXTURE.exists():  # The public versioned examples sit beside fixtures/.
    FIXTURE = HERE.parents[1] / "fixtures/exchange.json"
DEMO = {
    "PEPPER_NODE_ID": "c2ac44bde81feb47e5a5f5656ecbea765bdeb3d5c493b4bd02bcb94c5ada24ba",
    "PEPPER_BOT_TOKEN": "pepper_demo_only_1",
}


class Tests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        iroh.iroh_ffi.uniffi_set_default_event_loop(asyncio.get_running_loop())

    async def test_public_exchange(self):
        async def bind(alpns):
            ep = await iroh.Endpoint.bind(iroh.EndpointOptions(
                preset=iroh.preset_minimal(), bind_addr="127.0.0.1:0",
                relay_mode=iroh.RelayMode.disabled(), alpns=alpns))
            self.addAsyncCleanup(ep.close)
            return ep

        # Keep the peer on the published v1 protocol even if the worker changes.
        server = await bind([b"pepper/bot/1"])
        client = await bind([])
        for scenario in json.loads(FIXTURE.read_text(encoding="utf-8"))["scenarios"]:
            for steps in scenario["sessions"]:
                idle = any(step.get("client", {}).get("type") == "ping" for step in steps)
                with self.subTest(name=scenario["name"]), patch.object(bot, "HEARTBEAT", 0.2 if idle else 15):
                    async with asyncio.timeout(5):
                        await self.replay(client, server, steps, scenario)

    async def replay(self, client, server, steps, scenario):
        async def accept():
            incoming = await server.accept_next()
            return await (await incoming.accept()).connect()

        conn, peer = await asyncio.gather(client.connect(server.addr(), bot.ALPN), accept())
        task = asyncio.create_task(bot.session(conn, server.id(), DEMO["PEPPER_BOT_TOKEN"],
                                               scenario.get("destinationId"), group_only=scenario.get("groupOnly"),
                                               reactions=scenario.get("reactions", False)))
        try:
            stream = await peer.accept_bi()
            recv, send = bot.frames(stream.recv()), stream.send()
            for step in steps:
                if "node" in step:
                    data = json.dumps(step["node"], ensure_ascii=False).encode() + b"\n"
                    await send.write_all(data)
                else:
                    self.assertEqual(await anext(recv), step["client"])
            if steps[-1].get("node", {}).get("type") == "posted":
                await task
                return
            await send.finish()
            code = steps[-1].get("node", {}).get("code")
            expected = bot.StopBot if code in ("forbidden", "unauthorized") else ConnectionError
            with self.assertRaises(expected):
                await task
        finally:
            conn.close(0, b"")
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            peer.close(0, b"")

    def test_group_only_rejects_even_a_malformed_dm_with_a_matching_destination(self):
        destination = "cng_" + "a" * 32
        self.assertFalse(bot.accept_event({"kind": "dm", "destinationId": destination}, destination))

    async def test_no_token_before_peer_and_alpn_match(self):
        peer = iroh.SecretKey.generate().public()
        for remote, protocol in [(iroh.SecretKey.generate().public(), bot.ALPN), (peer, b"wrong")]:
            conn = Mock()
            conn.remote_id.return_value = remote
            conn.alpn.return_value = protocol
            with self.assertRaises(bot.StopBot):
                await bot.session(conn, peer, DEMO["PEPPER_BOT_TOKEN"])
            conn.open_bi.assert_not_called()

    async def test_post_requires_both_ids(self):
        destination = "cng_" + "a" * 32
        for target, key in [("cng_" + "b" * 32, "pine-loop-reopening-1"), (destination, "other")]:
            recv = AsyncMock()
            recv.read.return_value = bot.encode(type="posted", destinationId=target, requestId=key)
            with self.assertRaises(bot.StopBot):
                await bot.post_once(bot.frames(recv), AsyncMock(), destination)

    async def test_framing(self):
        recv = AsyncMock()
        recv.read.side_effect = [b'{"text":"\xf0\x9f', b'\x8c\xb2"}\n{}\n{"n":1}', b'']
        frames = bot.frames(recv)
        self.assertEqual(await anext(frames), {"text": "🌲"})
        self.assertEqual(await anext(frames), {})
        with self.assertRaises(ConnectionError):
            await anext(frames)
        for data in [b"\n", b"[]\n", b"\xff\n", b" " * (bot.MAX_FRAME + 1)]:
            recv.read.side_effect = [data]
            with self.assertRaises(bot.StopBot):
                await anext(bot.frames(recv))

    async def test_no_ack_until_matching_reply_confirmation(self):
        conn = Mock()
        conn.remote_id.return_value = iroh.SecretKey.generate().public()
        conn.alpn.return_value = bot.ALPN
        stream = Mock()
        conn.open_bi = AsyncMock(return_value=stream)
        stream.send.return_value = AsyncMock()
        stream.recv.return_value.read = AsyncMock(side_effect=[
            bot.encode(type="ready", botId="bot1", capabilities=["reply", "ack"]),
            bot.encode(type="event", eventId="one", kind="dm", chatId="c", senderId="s",
                       messageId="m", text="Which trail?"),
            bot.encode(type="pong") + bot.encode(type="replied", eventId="two", requestId="wrong"),
        ])
        with self.assertRaises(bot.StopBot):
            await bot.session(conn, conn.remote_id(), DEMO["PEPPER_BOT_TOKEN"])
        sent = [json.loads(call.args[0])["type"] for call in stream.send().write_all.await_args_list]
        self.assertEqual(sent, ["auth", "reply"])

    def test_relay_selection(self):
        _, _, urls, mode = bot.configuration(DEMO)
        self.assertEqual(urls, bot.DEFAULT_RELAYS)
        self.assertCountEqual(mode.relay_map().urls(), urls)
        for relays in [["https://z.example.org/"], ["https://z.example.org/", "https://a.example.org/"]]:
            _, _, urls, mode = bot.configuration(dict(DEMO, PEPPER_RELAY_URLS=", ".join(relays)))
            self.assertEqual(urls, relays)
            self.assertCountEqual(mode.relay_map().urls(), relays)

    async def test_dial_order_and_no_public_fallback(self):
        peer, _, defaults, _ = bot.configuration(DEMO)
        endpoint = AsyncMock()
        connected = object()
        endpoint.connect.side_effect = [TimeoutError, connected]
        self.assertIs(await bot.connect(endpoint, peer, defaults), connected)
        self.assertEqual([c.args[0].relay_url() for c in endpoint.connect.await_args_list], defaults)

        private = ["https://z.example.org/", "https://a.example.org/"]
        endpoint.reset_mock()
        endpoint.connect.side_effect = TimeoutError
        with self.assertRaises(ConnectionError):
            await bot.connect(endpoint, peer, private)
        self.assertEqual([c.args[0].relay_url() for c in endpoint.connect.await_args_list], private)

    def test_bad_settings(self):
        for key in DEMO:
            with self.assertRaises(bot.StopBot):
                bot.configuration({key: DEMO[key]})
        for urls in ["", " ", "http://x", "https://x,", "https://x,,https://y",
                     "https://user@x", "https://x?", "https://x#fragment", "https://x:99999",
                     "https://[::1]x", "https://relay bad", "https://bad..relay", "https://.", "https://", "https://x/%zz"]:
            with self.subTest(urls=urls), self.assertRaises(bot.StopBot):
                bot.configuration(dict(DEMO, PEPPER_RELAY_URLS=urls))
