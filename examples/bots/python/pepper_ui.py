"""Compose a native Pepper collection. Pure Python 3.11+, no network or I/O."""

import base64
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import KW_ONLY, dataclass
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

    def _wire(self) -> dict[str, Any]:
        options = [o if isinstance(o, Option) else Option(**o) for o in self.options]
        return {
            "type": "quickAdd", "id": _id(self.id), "actionId": _id(self.action),
            "field": _id(self.field), "placeholder": _line(self.placeholder),
            "allowCustom": True, "options": [o._wire() for o in options],
            "recent": _lines(self.recent, 4096),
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
    """Supply an application action without the move prefix, e.g. 'pack.42'."""

    action: str
    label: str
    _: KW_ONLY
    icon: str | None = None
    mask: str | None = None
    detail: str | None = None
    checked: bool | None = None
    edit: Edit | None = None

    def _wire(self, destination: str, style: str | None) -> dict[str, Any]:
        if self.action.startswith("move.v1."):
            raise ValueError("Collection adds the move prefix")
        action = _id(f"move.v1.{destination}.{_id(self.action)}")
        tile: dict[str, Any] = {}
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
            destination = "secondary" if style == "primary" else "primary"
            # The client uses this marker to insert the first history caption.
            if style == "primary" and self.secondary_caption == "Recently used":
                destination = "secondary.recent"
            cells = []
            for item in items:
                if destination == "secondary" and item.action.startswith("recent."):
                    raise ValueError("The recent. prefix is reserved for Recently used")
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
        if _id(id).startswith("notice:"):
            raise ValueError("Choose a tab ID outside the notice: namespace")
        blocks = self.blocks()
        view = {
            "surface": "tab", "id": id, "title": _line(title),
            "fallback": _line(fallback, 4096), "blocks": blocks,
        }

        def count(rows: list[dict[str, Any]]) -> int:
            return len(rows) + sum(count(row["blocks"]) for row in rows if "blocks" in row)

        if count(blocks) > 128:
            raise ValueError("A tab can contain at most 128 blocks")
        if len(json.dumps(view, ensure_ascii=False, separators=(",", ":")).encode()) > 48 * 1024:
            raise ValueError("A tab can contain at most 48 KiB")
        return view
