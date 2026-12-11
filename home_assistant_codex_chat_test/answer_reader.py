#!/usr/bin/env python3
"""Read only completed answers from the uniquely identifiable live Codex session."""
import hashlib
import json
import os
from collections import deque
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path("/config/codex/sessions").resolve()
LIMIT = 8 * 1024 * 1024
EMPTY = {"available": False, "busy": False, "messages": [], "key": "", "success": False}
CACHE = {}


def record(line):
    try:
        obj = json.loads(line)
        return obj if isinstance(obj, dict) else {}
    except (ValueError, UnicodeError):
        return {}


def active_path():
    candidates = set()
    for proc in Path("/proc").iterdir():
        if not proc.name.isdecimal():
            continue
        try:
            if Path(os.readlink(proc / "exe")).name != "codex":
                continue
            for fd in (proc / "fd").iterdir():
                try:
                    path = Path(os.readlink(fd)).resolve()
                    if path.is_relative_to(ROOT) and path.name.startswith("rollout-") and path.suffix == ".jsonl":
                        candidates.add(path)
                except (OSError, RuntimeError):
                    continue
        except OSError:
            continue
    roots = []
    for path in candidates:
        try:
            with path.open("rb") as f:
                meta = record(f.readline(LIMIT))
            p = meta.get("payload", {})
            if meta.get("type") != "session_meta" or not isinstance(p, dict):
                continue
            cwd = p.get("cwd", "")
            if not isinstance(cwd, str) or not (cwd == "/homeassistant" or cwd.startswith("/homeassistant/")):
                continue
            if p.get("parent_thread_id") or p.get("agent_nickname") or p.get("agent_role"):
                continue
            if p.get("source") not in ("cli", "vscode") or p.get("thread_source") not in (None, "user"):
                continue
            roots.append(path)
        except (OSError, ValueError):
            continue
    return roots[0] if len(roots) == 1 else None


def parse(lines):
    messages = deque(maxlen=80)
    prompts = []
    busy = success = False
    last = ""
    for line in lines:
        obj = record(line)
        if obj.get("type") != "event_msg":
            continue
        p = obj.get("payload", {})
        if not isinstance(p, dict):
            continue
        kind = p.get("type")
        if kind in ("task_started", "turn_started"):
            prompts = []
            busy, success = True, False
        elif kind == "user_message":
            msg = p.get("message")
            if isinstance(msg, str) and msg.strip():
                prompts.append(msg)
        elif kind == "item_completed":
            item = p.get("item")
            if isinstance(item, dict) and item.get("type") == "UserMessage":
                content = item.get("content")
                if isinstance(content, list):
                    msg = "\n".join(c["text"] for c in content if isinstance(c, dict) and c.get("type") in ("text", "Text") and isinstance(c.get("text"), str))
                    if msg.strip():
                        prompts.append(msg)
        elif kind in ("task_complete", "turn_complete"):
            busy = False
            msg = p.get("last_agent_message")
            last = str(p.get("turn_id") or obj.get("timestamp") or "")
            success = bool(last and isinstance(msg, str) and msg.strip() and not p.get("error"))
            if success:
                for prompt in dict.fromkeys(prompts):
                    messages.append({"role": "user", "text": prompt[:100000]})
                messages.append({"role": "assistant", "text": msg[:200000]})
            prompts = []
        elif kind in ("turn_aborted", "task_aborted", "thread_rolled_back"):
            busy = success = False
            prompts = []
            if kind == "thread_rolled_back":
                messages.clear()
    return {"busy": busy, "messages": list(messages), "last": last, "success": success}


def snapshot():
    path = active_path()
    if path is None:
        return EMPTY
    stat = path.stat()
    identity = (path, stat.st_ino, stat.st_size, stat.st_mtime_ns)
    if CACHE.get("identity") == identity:
        return CACHE["data"]
    with path.open("rb") as f:
        if stat.st_size > LIMIT:
            f.seek(stat.st_size - LIMIT)
            f.readline(LIMIT)
        data = f.read(LIMIT)
    end = data.rfind(b"\n")
    parsed = parse(data[:end + 1].splitlines()) if end >= 0 else parse([])
    key = hashlib.sha256((str(path) + ":" + parsed["last"]).encode()).hexdigest() if parsed["last"] else ""
    result = {"available": bool(parsed["messages"]), "busy": parsed["busy"],
              "messages": parsed["messages"], "key": key, "success": parsed["success"]}
    CACHE.update(identity=identity, data=result)
    return result


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/ha-codex-answers":
            self.send_error(404)
            return
        try:
            data = snapshot()
        except (OSError, ValueError, RuntimeError):
            data = EMPTY
        body = json.dumps(data, ensure_ascii=True).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 7683), Handler).serve_forever()
