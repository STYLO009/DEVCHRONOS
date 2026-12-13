"""Offline event buffer: bounded, crash-tolerant JSONL queue.

Layout: `<data-dir>/buffer/pending.jsonl`, one JSON object per line:
`{"id": "<eventId>", "event": {...}}`.

- Appends are serialized with a process lock and flushed per line.
- Bounded at `max_events` (default 50 000); when full the oldest entry is
  dropped with a warning.
- Crash tolerance: a torn/partial last line (or any unparseable line) is
  skipped on load instead of failing the whole queue.
- Delivery contract: `pop_batch()` peeks without removing; entries are removed
  only by `ack(ids)` after the API accepted them — so a crash between forward
  and ack re-forwards (the API deduplicates by eventId, so no journal dupes).
"""

from __future__ import annotations

import json
import threading
from collections import OrderedDict
from collections.abc import Iterable
from pathlib import Path
from typing import Any

import structlog

log = structlog.get_logger(__name__)

BUFFER_DIRNAME = "buffer"
BUFFER_FILENAME = "pending.jsonl"
DEFAULT_MAX_EVENTS = 50_000


class EventBuffer:
    def __init__(self, data_dir: Path, max_events: int = DEFAULT_MAX_EVENTS) -> None:
        self._dir = Path(data_dir) / BUFFER_DIRNAME
        self._path = self._dir / BUFFER_FILENAME
        self._max_events = max_events
        self._lock = threading.Lock()
        self._pending: OrderedDict[str, dict[str, Any]] = OrderedDict()
        self._load()

    @property
    def path(self) -> Path:
        return self._path

    def _load(self) -> None:
        if not self._path.is_file():
            return
        torn = 0
        try:
            text = self._path.read_text(encoding="utf-8")
        except OSError as exc:
            log.warning("buffer_load_failed", error=type(exc).__name__)
            return
        for line in text.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                entry = json.loads(line)
                event_id = str(entry["id"])
                event = entry["event"]
                if not isinstance(event, dict):
                    raise TypeError("event is not an object")
            except (ValueError, KeyError, TypeError):
                torn += 1
                continue
            if event_id not in self._pending:
                self._pending[event_id] = event
        if torn:
            log.warning("buffer_skipped_malformed_lines", count=torn)
        if len(self._pending) > self._max_events:
            overflow = len(self._pending) - self._max_events
            for _ in range(overflow):
                self._pending.popitem(last=False)
            log.warning("buffer_trimmed_on_load", dropped=overflow)
            self._rewrite_locked()

    def _rewrite_locked(self) -> None:
        self._dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        tmp = self._path.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8", newline="\n") as fh:
            for event_id, event in self._pending.items():
                fh.write(json.dumps({"id": event_id, "event": event}, ensure_ascii=False))
                fh.write("\n")
        tmp.replace(self._path)

    def _append_line(self, event_id: str, event: dict[str, Any]) -> None:
        self._dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        line = json.dumps({"id": event_id, "event": event}, ensure_ascii=False)
        with self._path.open("a", encoding="utf-8", newline="\n") as fh:
            fh.write(line)
            fh.write("\n")
            fh.flush()

    def append(self, event: dict[str, Any]) -> None:
        event_id = str(event.get("eventId", ""))
        if not event_id:
            raise ValueError("event has no eventId")
        with self._lock:
            if event_id in self._pending:
                return
            if len(self._pending) >= self._max_events:
                dropped_id, _ = self._pending.popitem(last=False)
                log.warning("buffer_full_dropped_oldest", dropped=dropped_id, max=self._max_events)
                self._rewrite_locked()
            self._pending[event_id] = event
            self._append_line(event_id, event)

    def append_many(self, events: Iterable[dict[str, Any]]) -> int:
        count = 0
        for event in events:
            self.append(event)
            count += 1
        return count

    def pop_batch(self, n: int) -> list[dict[str, Any]]:
        """Peek up to n pending events in arrival order (ack removes them)."""
        with self._lock:
            result: list[dict[str, Any]] = []
            for event in self._pending.values():
                result.append(event)
                if len(result) >= n:
                    break
            return result

    def ack(self, ids: Iterable[str]) -> int:
        """Remove acknowledged ids; rewrites the file when anything changed."""
        with self._lock:
            removed = 0
            for event_id in ids:
                if self._pending.pop(str(event_id), None) is not None:
                    removed += 1
            if removed:
                self._rewrite_locked()
            return removed

    def __len__(self) -> int:
        with self._lock:
            return len(self._pending)
