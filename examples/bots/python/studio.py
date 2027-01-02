"""Two offline Pepper Apps. Run python3 studio.py home, home-active, gear or gear-pack."""

import argparse
import hashlib
import json
import sys
from dataclasses import dataclass

from pepper_ui import (
    Button, Collection, Drawing, Edit, Intent, Metric, Option, Pack, Panel,
    Range, Search, Shape, Text, Tile, Toggle, View, When,
)


@dataclass(frozen=True)
class Scene:
    reading: bool = False
    brightness: int = 35

    @classmethod
    def apply(cls, fields):
        """Only accept a complete, valid form. Never execute a device command."""
        if set(fields) != {"reading", "brightness"} or fields["reading"] not in ("true", "false"):
            raise ValueError("Invalid scene")
        levels = {str(n): n for n in range(0, 101, 5)}
        if fields["brightness"] not in levels:
            raise ValueError("Invalid brightness")
        return cls(fields["reading"] == "true", levels[fields["brightness"]])


def skyline(reading):
    """Draw the window scene in native theme colors at any width."""
    shapes = [
        Shape("oval", 695, 80, 805, 360, "accent"),
        Shape("oval", 665, 40, 775, 315, "surface"),
        Shape("line", 40, 905, 960, 905, "muted", thickness=2),
    ]
    for i, roof in enumerate((610, 380, 490, 205, 440, 570, 450)):
        left = 58 + i * 128
        shapes.append(Shape("box", left, roof, left + 116, 900, "ink"))
        for j in range(4):
            x, y = left + 25 + (j % 2) * 44, roof + 55 + (j // 2) * 95
            lit = (i + j) % 3 == 0 or (reading and i == 3)
            shapes.append(Shape("box", x, y, x + 22, y + 55, "accent" if lit else "muted"))
    return Drawing("Night skyline with the reading lights " + ("on" if reading else "off"),
                   *shapes, height=132)


def home(scene=Scene()):
    """Recompose the dashboard from saved state, with a locally animated preview."""
    mode = "Reading" if scene.reading else "Evening"
    summary = f"{mode} · Living room at {scene.brightness}%"
    return View(
        "home", "At home",
        Panel(Text("Living room", style="title"), skyline(scene.reading),
              Panel(Metric("Scene", mode), Metric("Brightness", f"{scene.brightness}%"),
                    direction="row", tone="plain", padding=0), motion="fade"),
        Panel(Toggle("reading", "Reading lights", value=scene.reading),
              When("reading", "true",
                   Panel(Text("Desk and sofa lamps", style="success"),
                         Text("The overhead light stays off.", style="caption"),
                         tone="accent", motion="rise")),
              When("reading", "false", Text("Window lights only", style="caption")),
              Range("brightness", "Brightness", min=0, max=100, value=scene.brightness,
                    step=5, unit="%"),
              Button("apply", "Apply scene"), gap=12),
        Intent("share", "Share saved scene", summary),
        fallback=summary,
    ).wire()


GEAR = Pack({"version": 1, "rows": [
    {"id": "bodies", "label": "Sony cameras", "aliases": ["cameras", "Sony bodies"],
     "group": "camera", "rank": 0, "related": ["fx3", "a7"]},
    {"id": "fx3", "label": "Sony FX3", "aliases": ["cinema camera"], "group": "camera",
     "rank": 1, "related": ["stand"]},
    {"id": "a7", "label": "Sony α7 IV", "aliases": ["Sony A7 IV", "A7IV"], "group": "camera",
     "rank": 2, "related": ["stand"]},
    {"id": "stand", "label": "Tripod", "aliases": ["stand"], "group": "support"},
]})


def gear(packed=False, count=2):
    """The same action and field rules work for either lane and any prompt name."""
    item = Tile("restore" if packed else "pack", "Sony cameras", icon="📷",
                detail=str(count), checked=packed, edit=Edit(
                    "resize", field="bodies", title="Sony cameras",
                    label="Number of bodies", value=str(count)))
    collection = Collection(
        Search("kit", "add", field="equipment", placeholder="Find gear",
               options=[Option("Sony cameras", aliases=["cameras"]), Option("Tripod")],
               collection={"pack": GEAR.digest, "quantity": "bodies",
                           "moves": True, "secondaryCaption": "Packed"}),
        primary=[] if packed else [item], secondary=[item] if packed else [],
        primary_caption="To pack", secondary_caption="Packed",
    )
    status = "packed" if packed else "to pack"
    return collection.tab("gear", "Camera kit", f"{count} Sony cameras {status}")


async def run_home(app, db):
    """Single-owner demo. Save each exact publication before attempting delivery."""
    db.execute("""CREATE TABLE IF NOT EXISTS scenes(
        node TEXT, bot TEXT, event TEXT, body TEXT, revision INTEGER,
        UNIQUE(node, bot, event))""")
    scope = (app.peer.to_bytes().hex(), app.bot_id)

    async def publish(event_id, view):
        with db:
            db.execute("INSERT OR IGNORE INTO scenes VALUES(?,?,?,?,NULL)",
                       (*scope, event_id, json.dumps(view, ensure_ascii=False)))
        return await flush()

    async def flush():
        key, body, revision = db.execute(
            "SELECT event, body, revision FROM scenes WHERE node=? AND bot=? "
            "ORDER BY rowid DESC LIMIT 1", scope).fetchone()
        if revision is None:
            request = hashlib.sha256(json.dumps(["home", *scope, key, body]).encode()).hexdigest()
            revision = await app.publish("owner", json.loads(body), request)
            with db:
                db.execute("UPDATE scenes SET revision=? WHERE node=? AND bot=? AND event=?",
                           (revision, *scope, key))
        return revision

    revision = await publish("initial", home())
    while True:
        event = await app.next_event()
        if (event.get("kind") == "action" and event.get("owner") is True
                and event.get("surface") == "tab" and event.get("viewId") == "home"
                and event.get("revision") == revision and event.get("actionId") == "apply"
                and not any(k in event for k in ("target", "destinationId"))):
            try:
                scene = Scene.apply(event["fields"])
            except (KeyError, TypeError, ValueError):
                pass  # Untrusted input cannot change the saved scene.
            else:
                revision = await publish(event["eventId"], home(scene))
        await app.ack(event["eventId"])


def preview(name):
    if name == "gear-pack":
        return GEAR.data
    if name == "gear":
        view = gear()
    elif name == "home-active":
        view = home(Scene.apply({"reading": "true", "brightness": "70"}))
    else:
        view = home()
    return (json.dumps(view, indent=2, ensure_ascii=False) + "\n").encode()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("example", choices=["gear", "gear-pack", "home", "home-active"])
    sys.stdout.buffer.write(preview(parser.parse_args().example))
