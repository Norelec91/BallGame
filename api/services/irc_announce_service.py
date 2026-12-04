"""Public game-event announcements mirrored to an IRC channel.

The IRC counterpart of telegram_announce_service: every public announcement (new players,
conquests, combat outcomes, deploy change logs) is also said in one IRC channel. Ported from the
former norelecbot's IRC front end, announce-only: it never answers commands.

A single daemon thread keeps one TLS connection to the server, registers the nick (identifying
with NickServ when a password is set), joins the channel and reconnects with a growing back-off
(up to a minute) when the link drops. A no-op when unconfigured; say() never raises into the caller
and drops the text while the bot is not in the channel.

Bridge: the channel is linked to the Telegram group by TeleIRC, and the announcer already posts
there directly. Every line therefore starts with IRC_NO_FORWARD_PREFIX (a zero-width space, the same
string as TeleIRC's own IRC_NO_FORWARD_PREFIX), so the bridge does not echo it back to Telegram.
"""
import logging
import os
import queue
import socket
import ssl
import threading
import time

logger = logging.getLogger(__name__)

IRC_ANNOUNCE_ENABLED = os.getenv("IRC_ANNOUNCE_ENABLED", "").strip().lower() in ("1", "true", "yes", "on")
IRC_SERVER = os.getenv("IRC_SERVER", "").strip()
IRC_PORT = int(os.getenv("IRC_PORT", "6697") or 6697)
IRC_NICK = os.getenv("IRC_NICK", "").strip()
IRC_NICKSERV_PASSWORD = os.getenv("IRC_NICKSERV_PASSWORD", "")
IRC_CHANNEL = os.getenv("IRC_CHANNEL", "").strip()
# Default: U+200B, the zero-width space the TeleIRC bridge is configured to skip.
IRC_NO_FORWARD_PREFIX = os.getenv("IRC_NO_FORWARD_PREFIX", "​")

# The IRC line limit is 512 bytes including the "PRIVMSG #chan :" envelope and the server-added
# prefix the other clients see; 400 bytes of text leaves room for both.
_MAX_TEXT_BYTES = 400
_MAX_BACKOFF_SECONDS = 60
_QUEUE_SIZE = 200
# Flood control: a short burst, then one line every _SEND_INTERVAL seconds.
_BURST_LINES = 4
_SEND_INTERVAL = 1.0
_READ_TIMEOUT = 1.0

_stop = threading.Event()
_joined = threading.Event()
_outbox: "queue.Queue[str]" = queue.Queue(maxsize=_QUEUE_SIZE)


def is_configured() -> bool:
    return bool(IRC_ANNOUNCE_ENABLED and IRC_SERVER and IRC_NICK and IRC_CHANNEL)


def is_joined() -> bool:
    return _joined.is_set()


def wait_joined(timeout: float) -> bool:
    """Block up to `timeout` seconds for the bot to be in the channel (False if unconfigured)."""
    return is_configured() and _joined.wait(timeout)


def _split_utf8(text: str, max_bytes: int) -> list[str]:
    """Cut text into pieces of at most max_bytes UTF-8 bytes, preferring spaces, never splitting a
    character."""
    pieces = []
    while text:
        data = text.encode("utf-8")
        if len(data) <= max_bytes:
            pieces.append(text)
            break
        cut = data[:max_bytes].decode("utf-8", "ignore")
        space = cut.rfind(" ")
        if space > len(cut) // 2:
            cut = cut[:space]
        pieces.append(cut.rstrip())
        text = text[len(cut):].lstrip()
    return pieces


def _lines_for(text: str) -> list[str]:
    """IRC has no multi-line messages: one PRIVMSG per non-empty line, long lines split."""
    limit = _MAX_TEXT_BYTES - len(IRC_NO_FORWARD_PREFIX.encode("utf-8"))
    out = []
    for raw in (text or "").replace("\r", "").split("\n"):
        raw = raw.strip()
        if raw:
            out.extend(_split_utf8(raw, limit))
    return out


def say(text: str) -> None:
    """Queue an announcement for the channel; dropped while unconfigured or not joined."""
    if not is_configured():
        return
    if not _joined.is_set():
        logger.warning("IRC announcement dropped: not joined to %s", IRC_CHANNEL)
        return
    lines = _lines_for(text)
    logger.info("IRC announcement queued (%d line(s))", len(lines))
    for line in lines:
        try:
            _outbox.put_nowait(line)
        except queue.Full:
            logger.warning("IRC announce queue full, dropping a line")
            return


def _send(sock, line: str) -> None:
    sock.sendall((line + "\r\n").encode("utf-8"))


def _session(sock) -> None:
    """Register, then serve one connection until it drops or stop is requested."""
    nick = IRC_NICK
    _send(sock, f"NICK {nick}")
    _send(sock, f"USER {IRC_NICK} 0 * :Ball Game announcer")
    sock.settimeout(_READ_TIMEOUT)
    pending = b""
    sent_at: list[float] = []
    while not _stop.is_set():
        try:
            chunk = sock.recv(4096)
            if not chunk:
                logger.warning("IRC server closed the connection")
                return
            pending += chunk
        except (socket.timeout, ssl.SSLWantReadError):
            pass
        while b"\n" in pending:
            raw, _, pending = pending.partition(b"\n")
            line = raw.rstrip(b"\r").decode("utf-8", "replace")
            nick = _handle(sock, line, nick)
        if len(pending) > 4096:
            pending = b""   # not a line any server sends
        # Drain the outbox under flood control.
        now = time.monotonic()
        sent_at = [t for t in sent_at if now - t < _SEND_INTERVAL * _BURST_LINES]
        while _joined.is_set() and len(sent_at) < _BURST_LINES:
            try:
                text = _outbox.get_nowait()
            except queue.Empty:
                break
            _send(sock, f"PRIVMSG {IRC_CHANNEL} :{IRC_NO_FORWARD_PREFIX}{text}")
            sent_at.append(time.monotonic())


def _handle(sock, line: str, nick: str) -> str:
    """React to one server line; returns the (possibly changed) current nick."""
    prefix = ""
    if line.startswith(":"):
        prefix, _, line = line[1:].partition(" ")
    command, _, rest = line.partition(" ")
    if rest.startswith(":"):
        params, trailing, has_trailing = "", rest[1:], True
    else:
        params, sep, trailing = rest.partition(" :")
        has_trailing = bool(sep)
    args = params.split() + ([trailing] if has_trailing else [])
    sender = prefix.split("!", 1)[0]
    if command == "PING":
        _send(sock, f"PONG :{args[0] if args else ''}")
    elif command == "ERROR":
        logger.warning("IRC server closing the link: %s", args[0] if args else "")
    elif command == "001":
        nick = args[0] if args else nick
        if IRC_NICKSERV_PASSWORD:
            _send(sock, f"PRIVMSG NickServ :IDENTIFY {IRC_NICKSERV_PASSWORD}")
    elif command in ("376", "422"):   # end of MOTD / no MOTD: registration done
        _send(sock, f"JOIN {IRC_CHANNEL}")
    elif command in ("433", "437"):   # nick in use / unavailable
        nick += "_"
        _send(sock, f"NICK {nick}")
    elif command == "JOIN" and sender.lower() == nick.lower():
        _joined.set()
        logger.info("IRC announcer joined %s as %s", IRC_CHANNEL, nick)
    elif command == "KICK" and len(args) > 1 and args[1].lower() == nick.lower():
        _joined.clear()
        _send(sock, f"JOIN {IRC_CHANNEL}")
    return nick


def _run() -> None:
    context = ssl.create_default_context()
    backoff = 1
    while not _stop.is_set():
        try:
            with socket.create_connection((IRC_SERVER, IRC_PORT), timeout=15) as raw:
                with context.wrap_socket(raw, server_hostname=IRC_SERVER) as sock:
                    logger.info("IRC announcer connected to %s:%s", IRC_SERVER, IRC_PORT)
                    backoff = 1
                    try:
                        _session(sock)
                    finally:
                        _joined.clear()
                        if _stop.is_set():
                            try:
                                _send(sock, "QUIT :ciao")
                            except Exception:
                                pass
        except Exception as exc:
            _joined.clear()
            logger.warning("IRC announcer connection error: %s", exc)
        if _stop.wait(backoff):
            break
        backoff = min(backoff * 2, _MAX_BACKOFF_SECONDS)


def start() -> None:
    """Start the connection thread (lifespan startup). No-op when unconfigured."""
    if not is_configured():
        logger.info("IRC announcer disabled (set IRC_ANNOUNCE_ENABLED, IRC_SERVER, IRC_NICK, IRC_CHANNEL)")
        return
    _stop.clear()
    threading.Thread(target=_run, name="irc-announcer", daemon=True).start()


def stop() -> None:
    _stop.set()
