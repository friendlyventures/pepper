"""Compose native Pepper Apps. Pure Python 3.11+, no network or I/O."""

import base64
import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import KW_ONLY, dataclass, field
from typing import Any


def _id(value: str) -> str:
    if (not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,80}", value)
            or value in {"__proto__", "prototype", "constructor"}):
        raise ValueError("Expected a Pepper ID of 1 to 80 ASCII characters")
    return value


def _line(value: str, limit: int = 256) -> str:
    if (not isinstance(value, str) or not value or value.strip().strip("\ufeff") != value
            or len(value.encode()) > limit or re.search(r"[\x00-\x1f\x7f-\x9f]", value)):
        raise ValueError(f"Expected a trimmed line of at most {limit} UTF-8 bytes")
    return value


def _lines(values: Sequence[str], limit: int) -> list[str]:
    if isinstance(values, str):
        raise TypeError("Pass a sequence of lines, not a single string")
    return [_line(value, limit) for value in values]


def _object(value, keys):
    if not isinstance(value, dict) or value.keys() - set(keys.split()):
        raise ValueError(f"Expected an object with only these fields: {keys}")
    return value


def _array(value, limit):
    if not isinstance(value, list) or len(value) > limit:
        raise ValueError(f"Expected an array of up to {limit} entries")
    return value


def _integer(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"Expected an integer in [{low}, {high}]")
    return value


def _key(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", value):
        raise ValueError("Invalid pack key")
    return _id(value)


def _dictionary(value, limit):
    if not isinstance(value, dict) or len(value) > limit:
        raise ValueError(f"Expected a dictionary of up to {limit} entries")
    return value.items()


def _json(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()


@dataclass(frozen=True, init=False)
class Pack:
    """Encode and pin an app-owned catalog. Upload these exact bytes."""

    data: bytes = field(repr=False)
    digest: str

    def __init__(self, mapping: Mapping[str, Any]):
        obj = _object(dict(mapping), "version rows art policy")
        _integer(obj.get("version"), 1, 1)
        art = obj.get("art", {})
        for key, value in _dictionary(art, 4096):
            _key(key)
            _mask(value)

        rows = _array(obj.get("rows"), 8192)
        if not rows:
            raise ValueError("A pack needs at least one row")
        ids, references = set(), set()
        for row in rows:
            _object(row, "id label aliases art group tile rank related")
            key = _key(row.get("id"))
            if key in ids:
                raise ValueError("Duplicate row ID")
            ids.add(key)
            _line(row.get("label"), 96)
            for alias in _array(row.get("aliases", []), 32):
                _line(alias, 96)
            for name in ("group", "tile"):
                if name in row:
                    _key(row[name])
            if "art" in row and _key(row["art"]) not in art:
                raise ValueError("Missing row artwork")
            if "rank" in row:
                _integer(row["rank"], 0, 1_000_000)
            references.update(_key(k) for k in _array(row.get("related", []), 32))
        if references - ids:
            raise ValueError("Unknown related row")

        terms = "qualities units quantityUnits unitPhrases uncertain connectors"
        policy = _object(obj.get("policy", {}), terms + " initials artAliases")
        for name in terms.split():
            for term in _array(policy.get(name, []), 256):
                _line(term, 96)
        for name, limit in (("initials", 128), ("artAliases", 8192)):
            for term, key in _dictionary(policy.get(name, {}), limit):
                if term in ("__proto__", "prototype", "constructor") or (
                        name == "initials" and not re.fullmatch("[A-Z]", term)):
                    raise ValueError("Invalid policy key")
                _line(term, 96)
                if _key(key) not in art:
                    raise ValueError("Missing policy artwork")

        data = _json(obj)
        if len(data) > 4 * 1024 * 1024:
            raise ValueError("Pack exceeds 4 MiB")
        object.__setattr__(self, "data", data)
        object.__setattr__(self, "digest", hashlib.sha256(data).hexdigest())


def _collection(settings):
    obj = _object(dict(settings), "pack moves quantity secondaryCaption descriptions")
    if not obj:
        raise ValueError("Omit collection when unused")
    if "pack" in obj and (not isinstance(obj["pack"], str)
                          or not re.fullmatch("[0-9a-f]{64}", obj["pack"])):
        raise ValueError("Expected the lowercase pack digest")
    if "quantity" in obj:
        _id(obj["quantity"])
    for flag in ("moves", "descriptions"):
        if flag in obj and obj[flag] is not True:
            raise ValueError(f"Set {flag} to True or omit it")
    if "secondaryCaption" in obj:
        _line(obj["secondaryCaption"], 128)
        if not obj.get("moves"):
            raise ValueError("secondaryCaption requires moves")
    return obj


@dataclass(frozen=True)
class Option:
    """One searchable suggestion. A missing value submits the label."""

    label: str
    _: KW_ONLY
    aliases: Sequence[str] = ()
    value: str | None = None
    detail: str | None = None

    def _wire(self) -> dict[str, Any]:
        result: dict[str, Any] = {"label": _line(self.label)}
        if self.aliases:
            result["aliases"] = _lines(self.aliases, 256)
        if self.value is not None:
            result["value"] = _line(self.value, 4096)
        if self.detail is not None:
            result["detail"] = _line(self.detail)
        return result


@dataclass(frozen=True)
class Search:
    """Keep id, action and field stable across repaints to retain drafts."""

    id: str
    action: str
    _: KW_ONLY
    field: str
    placeholder: str
    options: Sequence[Option | Mapping[str, Any]] = ()
    recent: Sequence[str] = ()
    collection: Mapping[str, Any] | None = None

    def _wire(self) -> dict[str, Any]:
        options = [o if isinstance(o, Option) else Option(**o) for o in self.options]
        return {
            "type": "quickAdd", "id": _id(self.id), "actionId": _id(self.action),
            "field": _id(self.field), "placeholder": _line(self.placeholder),
            "allowCustom": True, "options": [o._wire() for o in options],
            "recent": _lines(self.recent, 4096),
            **({"collection": _collection(self.collection)} if self.collection is not None else {}),
        }


@dataclass(frozen=True)
class Edit:
    """A separate single-field prompt, scoped to one item."""

    action: str
    _: KW_ONLY
    field: str
    title: str
    label: str
    value: str
    submit: str = "Save"

    def _wire(self) -> dict[str, Any]:
        return {
            "actionId": _id(self.action),
            "prompt": {
                "field": _id(self.field), "title": _line(self.title),
                "label": _line(self.label), "value": _line(self.value, 4096),
                "submit": _line(self.submit),
            },
        }


def _mask(value: str) -> str:
    if not isinstance(value, str) or not 300 <= len(value) <= 3072:
        raise ValueError("Expected a 120 × 120 tile mask")
    runs = base64.b64decode(value, validate=True)
    if (base64.b64encode(runs).decode() != value
            or sum((run & 63) + 1 for run in runs) != 120 * 120):
        raise ValueError("Invalid tile mask encoding or dimensions")
    return value


@dataclass(frozen=True)
class Tile:
    """Supply the exact application action, e.g. 'pack.42'."""

    action: str
    label: str
    _: KW_ONLY
    icon: str | None = None
    mask: str | None = None
    detail: str | None = None
    checked: bool | None = None
    edit: Edit | None = None

    move: str | None = None
    order: int | None = None

    def _wire(self, destination: str | None, style: str | None) -> dict[str, Any]:
        action = _id(self.action)
        tile: dict[str, Any] = {}
        if self.order is not None:
            tile["order"] = _integer(self.order, 0, 1_000_000)
        if self.move is not None and self.move != destination:
            raise ValueError("Move must target the opposite lane with moves enabled")
        if destination:
            tile["move"] = destination
        if self.icon is not None:
            tile["icon"] = _line(self.icon, 32)
        if self.mask is not None:
            tile["mask"] = _mask(self.mask)
        if self.detail is not None:
            tile["detail"] = _line(self.detail, 128)
        if self.checked is not None:
            if not isinstance(self.checked, bool):
                raise ValueError("checked must be a boolean")
            tile["checked"] = self.checked
        if self.edit is not None:
            tile["edit"] = self.edit._wire()
        result = {"type": "button", "label": _line(self.label), "actionId": action, "tile": tile}
        if style:
            result["style"] = style
        return result


@dataclass(frozen=True)
class Shelf:
    """A browsable group of shortcuts that move into the primary grid."""

    label: str
    tiles: Sequence[Tile]
    _: KW_ONLY
    collapsed: bool = True


@dataclass(frozen=True)
class Collection:
    """An ordered, two-grid collection with native search and instant moves."""

    search: Search
    _: KW_ONLY
    primary: Sequence[Tile] = ()
    secondary: Sequence[Tile] = ()
    shelves: Sequence[Shelf] = ()
    primary_caption: str | None = None
    secondary_caption: str | None = None
    empty_hint: str | None = None

    def blocks(self) -> list[dict[str, Any]]:
        """Compile fresh blocks for a worker that manages its own view budget."""
        blocks = [self.search._wire()]
        actions = {self.search.action}

        def reserve(action: str) -> None:
            if action in actions:
                raise ValueError(f"Duplicate action ID: {action}")
            actions.add(action)

        def caption(text: str | None) -> None:
            if text is not None:
                blocks.append({"type": "text", "style": "caption", "text": _line(text)})

        def grid(items: Sequence[Tile], style: str | None = None) -> dict[str, Any]:
            moves = blocks[0].get("collection", {}).get("moves")
            destination = ("secondary" if style == "primary" else "primary") if moves else None
            cells = []
            for item in items:
                cell = item._wire(destination, style)
                reserve(cell["actionId"])
                if item.edit is not None:
                    reserve(item.edit.action)
                cells.append(cell)
            return {"type": "grid", "blocks": cells}

        if self.primary:
            caption(self.primary_caption)
            blocks.append(grid(self.primary, "primary"))
        if self.secondary:
            caption(self.secondary_caption)
            blocks.append(grid(self.secondary, "secondary"))
        if not self.primary and not self.secondary:
            caption(self.empty_hint)
        for shelf in self.shelves:
            if shelf.tiles:
                if not isinstance(shelf.collapsed, bool):
                    raise ValueError("collapsed must be a boolean")
                blocks.append({
                    "type": "section", "label": _line(shelf.label),
                    "collapsed": shelf.collapsed, "blocks": [grid(shelf.tiles)],
                })
        return blocks

    def tab(self, id: str, title: str, fallback: str) -> dict[str, Any]:
        """Build a complete tab, checking the single-view limits before sending."""
        return View(id, title, *self.blocks(), fallback=fallback).wire()


# Components return ordinary JSON-ready blocks, so workers can mix their own
# composition functions, existing blocks and the native control constructors.
Block = dict[str, Any]


def _enum(value, choices):
    if value not in choices.split():
        raise ValueError(f"Expected one of {choices}")
    return value


def _block(kind, **attrs):
    return {"type": kind, **{k: v for k, v in attrs.items() if v is not None}}


def Text(text: str, *, style="body") -> Block:
    return _block("text", text=_line(text, 4096),
                  style=_enum(style, "title body caption success error"))


def Metric(label: str, value: str, *, detail=None) -> Block:
    return _block("metric", label=_line(label), value=_line(value),
                  detail=None if detail is None else _line(detail))


def Button(action: str, label: str, *, style="primary", confirm=None) -> Block:
    return _block("button", actionId=_id(action), label=_line(label),
                  style=_enum(style, "primary secondary destructive"),
                  confirm=None if confirm is None else _line(confirm))


def Toggle(id: str, label: str, *, value=False) -> Block:
    if not isinstance(value, bool):
        raise ValueError("Toggle needs a boolean")
    return _block("toggle", id=_id(id), label=_line(label), value=value)


def Range(id: str, label: str, *, min: int, max: int, value: int, step=1, unit=None) -> Block:
    """A native stepped control. Actions carry a canonical decimal string."""
    _integer(min, -1_000_000, 999_999)
    _integer(max, min + 1, 1_000_000)
    _integer(value, min, max)
    _integer(step, 1, 1_000_000)
    if (max - min) % step or (value - min) % step:
        raise ValueError("Range max and value must align with step")
    return _block("range", id=_id(id), label=_line(label), min=min, max=max, value=value,
                  step=step, unit=None if unit is None else _line(unit, 32))


def Choice(id: str, label: str, options: Mapping[str, str], *, value: str) -> Block:
    if not 1 <= len(options) <= 64 or value not in options:
        raise ValueError("Supply 1 to 64 options including the selected ID")
    return _block("choice", id=_id(id), label=_line(label), value=value,
                  options=[{"id": _id(k), "label": _line(v)} for k, v in options.items()])


def Input(id: str, label: str, *, value="", keyboard="text", lines=1,
          required=False, placeholder=None) -> Block:
    if not isinstance(value, str) or len(value.encode()) > 4096 or type(required) is not bool:
        raise ValueError("Invalid input value or required flag")
    return _block("input", id=_id(id), label=_line(label), value=value,
                  keyboard=_enum(keyboard, "text email number decimal phone"),
                  lines=_integer(lines, 1, 8), required=required,
                  placeholder=None if placeholder is None else _line(placeholder))


def Intent(kind: str, label: str, text: str) -> Block:
    """Ask the user to copy or share supplied text on their device."""
    return {"type": "intent", "kind": _enum(kind, "copy share"),
            "label": _line(label), "text": _line(text, 4096)}


def Shape(kind: str, x: int, y: int, x2: int, y2: int, color: str, *, thickness=None) -> Block:
    shape = {"kind": _enum(kind, "line box oval"),
             "color": _enum(color, "ink muted accent success danger surface")}
    for key, n in zip(("x", "y", "x2", "y2"), (x, y, x2, y2)):
        shape[key] = _integer(n, 0, 1000)
    if thickness is not None:
        if kind != "line":
            raise ValueError("Only lines accept thickness")
        shape["thickness"] = _integer(thickness, 1, 12)
    return shape


def Drawing(label: str, *shapes: Block, height=144) -> Block:
    _integer(len(shapes), 1, 48)
    return _block("drawing", label=_line(label), shapes=list(shapes),
                  height=_integer(height, 40, 400))


def When(field: str, equals: str, *children: Block) -> Block:
    """A passive branch driven by a local form field."""
    if not isinstance(equals, str) or len(equals.encode()) > 256:
        raise ValueError("Invalid comparison string")
    return _block("when", field=_id(field), equals=equals, blocks=list(children))


def Panel(*children: Block, direction="column", gap=8, padding=12, radius=14,
          tone="card", motion=None) -> Block:
    return _block("panel", blocks=list(children), direction=_enum(direction, "row column wrap"),
                  gap=_integer(gap, 0, 32), padding=_integer(padding, 0, 32),
                  radius=_integer(radius, 0, 32), tone=_enum(tone, "card plain accent"),
                  motion=None if motion is None else _enum(motion, "fade rise"))


def _check_tree(blocks, surface):
    count = 0
    names, actions = set(), set()

    def reserve(table, key):
        if _id(key) in table:
            raise ValueError(f"Duplicate ID: {key}")
        table.add(key)

    def visit(rows, depth, passive=False):
        nonlocal count
        if not rows or depth > 4:
            raise ValueError("Expected nonempty blocks up to four levels deep")
        count += len(rows)
        for i, row in enumerate(rows):
            kind = row["type"]
            if kind == "quickAdd":
                if surface != "tab" or depth != 1 or i:
                    raise ValueError("Search must come first on a tab")
                reserve(names, row["field"])
            if kind in ("toggle", "range", "input", "choice"):
                reserve(names, row["id"])
            if passive and kind in ("button", "intent", "toggle", "range", "choice", "input"):
                raise ValueError("When needs passive children")
            if "actionId" in row:
                reserve(actions, row["actionId"])
            if "edit" in row.get("tile", {}):
                reserve(actions, row["tile"]["edit"]["actionId"])
            if "blocks" in row:
                visit(row["blocks"], depth + 1, passive or kind == "when")
            if kind == "segments":
                for option in row["options"]:
                    visit(option["blocks"], depth + 1, True)

    visit(blocks, 1)
    if count > 128:
        raise ValueError("A view can contain at most 128 blocks")


class View:
    """Compose a native view. wire() returns an independent publication snapshot."""

    def __init__(self, id: str, title: str, *children: Block, fallback: str, surface="tab"):
        if _id(id).startswith("notice:"):
            raise ValueError("Choose a view ID outside the notice: namespace")
        _check_tree(children, _enum(surface, "tab message keyboard"))
        self._data = _json({"surface": surface, "id": id, "title": _line(title),
                            "fallback": _line(fallback, 4096), "blocks": children})
        if len(self._data) > 48 * 1024:
            raise ValueError("A view can contain at most 48 KiB")

    def wire(self) -> Block:
        return json.loads(self._data)
