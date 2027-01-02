"""Exercise the authenticated-stream helper and retry paths without a live node."""

import base64
import json
import sqlite3
import unittest
from unittest.mock import AsyncMock, Mock

import bot
import studio
from pepper_ui import Pack


class AppTests(unittest.IsolatedAsyncioTestCase):
    async def test_pack_retry_from_zero_and_fast_ack(self):
        pack = Pack({"version": 1, "rows": [{"id": str(i), "label": "x"*80} for i in range(800)]})
        frames = []

        async def exchange(frame):
            frames.append(frame)
            part = base64.b64decode(frame["data"], validate=True)
            self.assertEqual(len(part), min(32768, len(pack.data) - frame["offset"]))
            if len(frames) == 2:
                raise ConnectionError
            return {"type": "pack", "pack": frame["pack"], "target": frame["target"],
                    "offset": frame["offset"] + len(part)}

        with self.assertRaises(ConnectionError):
            await bot.publish_pack(exchange, "owner", pack)
        await bot.publish_pack(exchange, "owner", pack)
        self.assertEqual(frames[0], frames[2])
        self.assertEqual(b"".join(base64.b64decode(f["data"]) for f in frames[2:]), pack.data)
        fast = AsyncMock(return_value={"type": "pack", "pack": pack.digest, "target": "owner",
                                       "offset": len(pack.data)})
        await bot.publish_pack(fast, "owner", pack)
        fast.assert_awaited_once()

    async def test_rejections(self):
        pack = studio.GEAR
        ack = {"type": "pack", "target": "owner", "pack": pack.digest, "offset": len(pack.data)}
        for response, error in [
            (dict(ack, offset=0), bot.StopBot), (dict(ack, target="elsewhere"), bot.StopBot),
            (dict(ack, pack="b"*64), bot.StopBot), ({"type": "error", "code": "busy"}, ConnectionError),
            ({"type": "error", "code": "invalid"}, bot.PackRejected),
        ]:
            with self.assertRaises(error):
                await bot.publish_pack(AsyncMock(return_value=response), "owner", pack)

    async def test_interleaved_event_and_pong(self):
        conn = Mock()
        conn.alpn.return_value = bot.ALPN
        peer = conn.remote_id()
        stream = Mock()
        conn.open_bi = AsyncMock(return_value=stream)
        send = stream.send()
        send.write_all = AsyncMock()
        caps = ["ui.v1", "ui.apps.v1", "ui.packs.v1"]
        stream.recv().read = AsyncMock(return_value=b"".join((
            bot.encode(type="ready", botId="demo", capabilities=["ack", *caps]),
            bot.encode(type="event", kind="action", eventId="evt"),
            bot.encode(type="pong"),
            bot.encode(type="pack", pack=studio.GEAR.digest, target="owner", offset=len(studio.GEAR.data)),
            bot.encode(type="published", requestId="a"*64, revision=3),
            bot.encode(type="acked", eventId="evt"),
        )))
        async with bot.AppSession(conn, peer, "test", caps) as app:
            await bot.publish_pack(app.exchange, "owner", studio.GEAR)
            self.assertEqual(await app.publish("owner", studio.home(), "a"*64), 3)
            await app.ack((await app.next_event())["eventId"])
        self.assertEqual([json.loads(c.args[0])["type"] for c in send.write_all.await_args_list],
                         ["auth", "pack", "ui", "ack"])

    async def test_dashboard_recovers_lost_receipt_and_ignores_stale_events(self):
        event = dict(kind="action", owner=True, actionId="apply", surface="tab", viewId="home",
                     revision=1, eventId="apply-1", actorGrant="cua_" + "a"*43,
                     fields=dict(reading="true", brightness="70"))
        app = Mock(bot_id="demo")
        app.peer.to_bytes.return_value = b"peer"
        app.ack = AsyncMock()
        app.publish = AsyncMock(side_effect=[1, ConnectionError(), 2])
        app.next_event = AsyncMock(side_effect=[event, event, dict(event, eventId="old"),
                                   dict(event, revision=2, owner=False), ConnectionError()])
        db = sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        for _ in range(2):
            with self.assertRaises(ConnectionError):
                await studio.run_home(app, db)
        first, pending, replay = app.publish.await_args_list
        self.assertEqual(first.args[1], studio.home())
        self.assertEqual(pending, replay)
        self.assertEqual(replay.args[1], studio.home(studio.Scene(True, 70)))
        self.assertEqual(app.ack.await_count, 3)
