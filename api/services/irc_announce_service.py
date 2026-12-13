"""Public game-event announcements mirrored to an IRC channel.

The IRC counterpart of telegram_announce_service: every public announcement (new players,
conquests, combat outcomes, deploy change logs) is also said in one IRC channel. Ported from the
former norelecbot's IRC front end. It also listens for TheConquister37: "We @TheConquister37" in the
channel takes the throne for the game account linked to the sender's nick, and "!link <game username>"
in a private message asks to link the nick to that account, confirmed by the player in the game
(api/services/chat_link_service.py). "!addquote", "!quotes" and "!delquote" (channel or private) manage the
announcer's quotes (api/services/quote_service.py). All are honoured
only for a nick identified with NickServ, checked with WHOIS (numeric 307) before acting, so nobody can
claim under someone else's nick.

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
# Outgoing lines as (command, target, text): announcements go to the channel, replies to a nick.
_outbox: "queue.Queue[tuple[str, str, str]]" = queue.Queue(maxsize=_QUEUE_SIZE)
# Chat actions waiting for a WHOIS answer, per lower-cased nick: (action, nick, argument).
_pending: dict[str, list[tuple[str, str, str]]] = {}
_identified: set[str] = set()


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
            _outbox.put_nowait(("PRIVMSG", IRC_CHANNEL, line))
        except queue.Full:
            logger.warning("IRC announce queue full, dropping a line")
            return


def _reply(command: str, target: str, text: str) -> None:
    """Queue a reply (PRIVMSG to the channel, NOTICE to a nick); never raises."""
    for line in _lines_for(text):
        try:
            _outbox.put_nowait((command, target, line))
        except queue.Full:
            return


def _run_action(action: str, nick: str, argument: str, identified: bool) -> None:
    """Carry out a chat action once WHOIS has told whether the nick is identified (worker thread: DB)."""
    from api.services import chat_link_service
    try:
        if not identified:
            _reply("NOTICE", nick, chat_link_service.NOT_IDENTIFIED_IRC)
        elif action == "claim":
            reply = chat_link_service.claim_by_irc(nick)
            if reply == chat_link_service.NOT_LINKED_IRC:
                _reply("NOTICE", nick, reply)
            elif reply:
                _reply("PRIVMSG", IRC_CHANNEL, reply)
        elif action == "link":
            _reply("NOTICE", nick, chat_link_service.request_irc_now(argument, nick))
        elif action in ("addquote", "quotes", "delquote"):
            from api.services import quote_service
            reply = quote_service.run_command(
                action, argument,
                player_lookup=lambda db: chat_link_service.player_for_irc(db, nick),
                admin=quote_service.is_irc_admin(nick),
                prefix="!",
                how_to_link="scrivimi in privato !link <nome utente del gioco>",
            )
            if reply:
                # An added quote is told to the channel; the list and deletions go to the sender only.
                if action == "addquote" and "hai aggiunto la citazione" in reply:
                    _reply("PRIVMSG", IRC_CHANNEL, reply)
                else:
                    _reply("NOTICE", nick, reply)
    except Exception:
        logger.exception("IRC chat action %s failed", action)


def _on_message(sock, sender: str, target: str, text: str, nick: str) -> None:
    """A PRIVMSG: queue the trigger, a link request or a quote command behind a WHOIS of the sender."""
    from api.services.telegram_conquister_service import TRIGGER
    text = text.strip()
    if target.lower() == IRC_CHANNEL.lower() and text == TRIGGER:
        action, argument = "claim", ""
    elif target.lower() == nick.lower() and text.split()[:1] and text.split()[0].lower() == "!link":
        parts = text.split(None, 1)
        if len(parts) < 2:
            _reply("NOTICE", sender, "Uso: !link <nome utente del gioco>, poi conferma nel gioco.")
            return
        action, argument = "link", parts[1].strip()
    elif (target.lower() in (IRC_CHANNEL.lower(), nick.lower()) and text.split()[:1]
          and text.split()[0].lower() in ("!addquote", "!quotes", "!delquote")):
        parts = text.split(None, 1)
        action, argument = parts[0].lower()[1:], (parts[1].strip() if len(parts) > 1 else "")
    else:
        return
    key = sender.lower()
    if key not in _pending:
        _pending[key] = []
        _identified.discard(key)
        _send(sock, f"WHOIS {sender}")
    _pending[key].append((action, sender, argument))


def _send(sock, line: str) -> None:
    sock.sendall((line + "\r\n").encode("utf-8"))


def _session(sock) -> None:
    """Register, then serve one connection until it drops or stop is requested."""
    nick = IRC_NICK
    _pending.clear()   # WHOIS answers from a dropped connection never arrive
    _identified.clear()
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
                command, target, text = _outbox.get_nowait()
            except queue.Empty:
                break
            # The no-forward prefix keeps channel lines from being echoed to Telegram by TeleIRC.
            prefix = IRC_NO_FORWARD_PREFIX if target.lower() == IRC_CHANNEL.lower() else ""
            _send(sock, f"{command} {target} :{prefix}{text}")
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
    elif command == "PRIVMSG" and len(args) > 1 and sender:
        _on_message(sock, sender, args[0], args[1], nick)
    elif command == "307" and len(args) > 1:   # WHOIS: "has identified for this nick"
        _identified.add(args[1].lower())
    elif command in ("318", "401") and len(args) > 1:   # end of WHOIS / no such nick
        key = args[1].lower()
        identified = key in _identified
        _identified.discard(key)
        for action, who, argument in _pending.pop(key, []):
            threading.Thread(target=_run_action, args=(action, who, argument, identified),
                             daemon=True).start()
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
