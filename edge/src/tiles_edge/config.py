"""The agent's single configuration file (TOML).

    [tiles]
    url = "https://tiles.example.com"      # the Tiles API; HTTPS unless it is this machine
    token_file = "/etc/tiles-edge/token"   # or set TILES_EDGE_TOKEN
    ca_file = "/etc/tiles-edge/ca.pem"     # optional: trust this CA too (e.g. a TLS-inspecting proxy)

    [agent]
    heartbeat_seconds = 30

    [[opcua]]                              # one per OPC UA server (needs tiles-edge[opcua])
    name = "press-line"
    endpoint = "opc.tcp://10.0.0.5:4840"
    security = "Basic256Sha256-SignAndEncrypt"
    certificate = "opcua/agent.der"        # this agent's application certificate and key
    private_key = "opcua/agent.pem"        #   (tiles-edge opcua cert creates them)
    server_certificate = "opcua/server.der"  # the server's, pinned (tiles-edge opcua server-cert)

    [[opcua.signals]]
    node = "ns=2;s=Press1.Temperature"
    signal = "press1.temperature"

MQTT brokers ([[mqtt]]) and SQL databases ([[sql]]) are configured the same
way; see README.md.

Relative paths are resolved against the config file's folder.
"""

import hashlib
import logging
import os
import re
import socket
import ssl
import tomllib
import zoneinfo
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

log = logging.getLogger("tiles_edge.config")

TOKEN_ENV = "TILES_EDGE_TOKEN"  # noqa: S105 - the variable's name, not a secret
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class ConfigError(Exception):
    """The configuration is missing, unreadable or invalid. The message says which and how to fix it."""


# OPC UA security: policy-mode, or None (only with allow_unsecured = true).
OPCUA_POLICIES = ("Basic256Sha256", "Aes128Sha256RsaOaep", "Aes256Sha256RsaPss")
OPCUA_MODES = ("Sign", "SignAndEncrypt")
OPCUA_SECURITY = tuple(f"{p}-{m}" for p in OPCUA_POLICIES for m in OPCUA_MODES)
NAME_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$")
# Tiles signal IDs: lower case, e.g. press1.temperature
SIGNAL_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._-]{0,127}$")


@dataclass(frozen=True)
class OpcUaSignal:
    node: str  # an OPC UA NodeId string, e.g. ns=2;s=Press1.Temperature
    signal: str  # the Tiles signal ID it maps to


@dataclass(frozen=True)
class OpcUaConfig:
    name: str
    endpoint: str
    security: str  # one of OPCUA_SECURITY, or "None"
    certificate: Path | None
    private_key: Path | None
    server_certificate: Path | None
    application_uri: str
    username: str | None
    password_file: Path | None
    publishing_interval_ms: int
    signals: tuple[OpcUaSignal, ...]

    @property
    def secured(self) -> bool:
        return self.security != "None"


MQTT_FORMATS = ("value", "json", "sparkplug")
# The name some Sparkplug publishers give the property that holds a metric's unit.
UNIT_PROPERTY = "engUnit"


@dataclass(frozen=True)
class MqttTopic:
    """One subscription. `value` and `json` topics carry one signal; `sparkplug` topics carry
    many metrics, each mapped to a signal."""

    topic: str  # an MQTT topic; sparkplug topics may use + and # wildcards
    format: str  # one of MQTT_FORMATS
    signal: str | None  # value and json
    value_path: str  # json: where the value is, e.g. "value" or "data.temp"
    time_path: str | None  # json: where the timestamp is (epoch milliseconds or ISO 8601)
    metrics: dict[str, str]  # sparkplug: metric name -> signal
    unit_path: str | None = None  # json: where the value's unit is, if the message says
    unit_property: str = UNIT_PROPERTY  # sparkplug: the metric property that holds its unit


@dataclass(frozen=True)
class MqttConfig:
    name: str
    host: str
    port: int
    tls: bool
    ca_file: Path | None
    client_certificate: Path | None
    client_key: Path | None
    username: str | None
    password_file: Path | None
    client_id: str
    qos: int
    topics: tuple[MqttTopic, ...]

    @property
    def broker(self) -> str:
        return f"{'mqtts' if self.tls else 'mqtt'}://{self.host}:{self.port}"

    @property
    def signals(self) -> list[str]:
        return [t.signal for t in self.topics if t.signal] + [s for t in self.topics for s in t.metrics.values()]


SQL_ENGINES = {"postgresql": 5432, "sqlserver": 1433, "sqlite": 0}  # and their default ports
# Where a query starts the first time: as the watermark column stores it.
Watermark = int | str | datetime
WATERMARK_PARAM = re.compile(r"(?<![:\w]):watermark\b")


@dataclass(frozen=True)
class SqlQuery:
    """One polled query. Wide rows map columns to signals; long rows (one reading per row) map
    the values of `signal_column` to signals and read the value from `value_column`."""

    name: str
    query: str  # a SELECT with :watermark, ordered by the watermark column
    watermark: str  # the column that increases with every new row
    start: Watermark
    time: str  # the column holding each reading's time
    columns: dict[str, str]  # wide: column -> signal
    signal_column: str | None  # long
    value_column: str | None
    signals: dict[str, str]  # long: value of signal_column -> signal
    unit_column: str | None = None  # long: the column holding each reading's unit

    @property
    def mapped(self) -> list[str]:
        return list(self.columns.values()) + list(self.signals.values())


@dataclass(frozen=True)
class SqlConfig:
    name: str
    engine: str  # one of SQL_ENGINES
    host: str | None
    port: int
    database: str | None
    path: Path | None  # sqlite
    username: str | None
    password_file: Path | None
    tls: bool
    ca_file: Path | None  # postgresql: trust this CA instead of the system's
    poll_seconds: int
    max_rows: int
    timeout_seconds: int
    timezone: zoneinfo.ZoneInfo  # for date-times stored without a time zone
    queries: tuple[SqlQuery, ...]

    @property
    def signals(self) -> list[str]:
        return [s for q in self.queries for s in q.mapped]

    @property
    def source(self) -> str:
        return str(self.path) if self.engine == "sqlite" else f"{self.engine}://{self.host}:{self.port}/{self.database}"


@dataclass(frozen=True)
class Config:
    url: str
    token: str
    ca_file: Path | None
    heartbeat_seconds: int
    timeout_seconds: float
    opcua: tuple[OpcUaConfig, ...] = ()
    mqtt: tuple[MqttConfig, ...] = ()
    sql: tuple[SqlConfig, ...] = ()
    # Where samples wait until Tiles has them (T2.04), and how many it may hold.
    buffer_path: Path = Path("/var/lib/tiles-edge/buffer.sqlite")
    buffer_max_samples: int = 20_000_000


def _table(data: dict[str, Any], name: str) -> dict[str, Any]:
    table = data.get(name, {})
    if not isinstance(table, dict):
        raise ConfigError(f"[{name}] must be a table")
    return table


def _known(table: dict[str, Any], where: str, keys: set[str]) -> None:
    unknown = sorted(set(table) - keys)
    if unknown:
        raise ConfigError(f"unknown setting(s) in {where}: {', '.join(unknown)}")


def _url(raw: object) -> str:
    if not isinstance(raw, str) or not raw:
        raise ConfigError('[tiles] url is required, e.g. url = "https://tiles.example.com"')
    parts = urlsplit(raw)
    try:
        parts.port  # noqa: B018 - urlsplit checks the port only when it is read
    except ValueError:
        raise ConfigError(f"[tiles] url has an invalid port: {raw!r}") from None
    if parts.scheme not in {"https", "http"} or not parts.hostname:
        raise ConfigError(f"[tiles] url must be an http(s) URL, not {raw!r}")
    if parts.scheme == "http" and parts.hostname not in LOCAL_HOSTS:
        raise ConfigError(
            "[tiles] url must use https: the agent only sends plant data over TLS "
            "(plain http is allowed for localhost, for development)"
        )
    if parts.query or parts.fragment:
        raise ConfigError("[tiles] url must not have a query or fragment")
    return raw.rstrip("/")


def _token(tiles: dict[str, Any], base: Path, env: dict[str, str]) -> str:
    if env.get(TOKEN_ENV):
        token = env[TOKEN_ENV]
    elif "token_file" in tiles:
        path = base / str(tiles["token_file"])
        try:
            token = path.read_text().strip()
        except PermissionError:
            raise ConfigError(
                f"can't read the token file {path}: permission denied for this user (uid {os.getuid()}); "
                "give it the file (chown) or set TILES_EDGE_TOKEN instead"
            ) from None
        except OSError as e:
            raise ConfigError(f"can't read the token file {path}: {e.strerror}") from None
        mode = path.stat().st_mode & 0o777
        if mode & 0o077:  # anyone else on the host could send readings as this site (T5.07)
            log.warning(
                "the token file %s can be read by other users (mode %o): chmod 600 it, or set %s instead",
                path,
                mode,
                TOKEN_ENV,
            )
    else:
        raise ConfigError(f"no agent token: set [tiles] token_file or the {TOKEN_ENV} environment variable")
    if not token.startswith("tla_"):
        raise ConfigError("the agent token should start with tla_; register the agent in Tiles to get one")
    return token


# The heartbeat reports every connector; the Tiles API takes at most this many.
MAX_CONNECTORS = 100


def _opcua(raw: object, base: Path, need_signals: bool) -> tuple[OpcUaConfig, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list) or not all(isinstance(t, dict) for t in raw):
        raise ConfigError("[[opcua]] must be a list of tables (write each server as [[opcua]])")
    keys = {
        "name",
        "endpoint",
        "security",
        "allow_unsecured",
        "certificate",
        "private_key",
        "server_certificate",
        "application_uri",
        "username",
        "password_file",
        "publishing_interval_ms",
        "signals",
    }
    connectors: list[OpcUaConfig] = []
    for table in raw:
        name = table.get("name")
        if not isinstance(name, str) or not NAME_PATTERN.match(name):
            raise ConfigError("each [[opcua]] needs a name: letters, digits, dot, dash or underscore; up to 63")
        where = f"[[opcua]] {name}"
        _known(table, where, keys)
        endpoint = table.get("endpoint")
        if not isinstance(endpoint, str) or urlsplit(endpoint).scheme != "opc.tcp" or not urlsplit(endpoint).hostname:
            raise ConfigError(f'{where}: endpoint must be an opc.tcp:// address, e.g. "opc.tcp://10.0.0.5:4840"')
        try:
            urlsplit(endpoint).port  # noqa: B018 - checked only when read
        except ValueError:
            raise ConfigError(f"{where}: endpoint has an invalid port: {endpoint!r}") from None
        security = table.get("security", "Basic256Sha256-SignAndEncrypt")
        if security == "None":
            if table.get("allow_unsecured") is not True:
                raise ConfigError(
                    f'{where}: security = "None" sends plant data unsigned and unencrypted; '
                    "set allow_unsecured = true as well if that is really intended"
                )
        elif security not in OPCUA_SECURITY:
            raise ConfigError(f'{where}: security must be one of {", ".join(OPCUA_SECURITY)}, or "None"')

        def path(key: str, table: dict[str, Any] = table, where: str = where) -> Path | None:
            value = table.get(key)
            if value is None:
                return None
            if not isinstance(value, str) or not value:
                raise ConfigError(f"{where}: {key} must be a file path")
            return base / value

        certificate, private_key, server_certificate = (
            path("certificate"),
            path("private_key"),
            path("server_certificate"),
        )
        if security != "None" and not (certificate and private_key and server_certificate):
            raise ConfigError(
                f"{where}: a secured connection needs certificate, private_key and server_certificate "
                "(the server's certificate is pinned: the agent never trusts whatever the server presents)"
            )
        username = table.get("username")
        if username is not None and (not isinstance(username, str) or not username):
            raise ConfigError(f"{where}: username must be text")
        password_file = path("password_file")
        if (username is None) != (password_file is None):
            raise ConfigError(f"{where}: set username and password_file together")
        if username is not None and security == "None":
            raise ConfigError(
                f"{where}: a username and password need a secured connection; without one they travel in clear"
            )
        interval = table.get("publishing_interval_ms", 1000)
        if not isinstance(interval, int) or isinstance(interval, bool) or not 50 <= interval <= 3_600_000:
            raise ConfigError(f"{where}: publishing_interval_ms must be a whole number from 50 to 3600000")
        app_uri = table.get("application_uri", f"urn:tiles-edge:{socket.gethostname()}")
        if not isinstance(app_uri, str) or not app_uri.startswith("urn:"):
            raise ConfigError(f"{where}: application_uri must be a URN, e.g. urn:tiles-edge:press-line")

        raw_signals = table.get("signals", [])
        # Setting up (browsing for node IDs) comes before there is anything to map.
        if not isinstance(raw_signals, list) or (need_signals and not raw_signals):
            raise ConfigError(f"{where}: list the nodes to read as [[opcua.signals]] with node and signal")
        signals: list[OpcUaSignal] = []
        for s in raw_signals:
            if not isinstance(s, dict):
                raise ConfigError(f"{where}: each [[opcua.signals]] must be a table")
            _known(s, f"{where} [[opcua.signals]]", {"node", "signal"})
            node, signal = s.get("node"), s.get("signal")
            if not isinstance(node, str) or not node:
                raise ConfigError(f'{where}: each signal needs a node, e.g. node = "ns=2;s=Press1.Temperature"')
            if not isinstance(signal, str) or not SIGNAL_PATTERN.match(signal):
                raise ConfigError(
                    f"{where}: signal {signal!r} must be a Tiles signal ID: lower-case letters, digits, "
                    "dot, dash or underscore, e.g. press1.temperature"
                )
            signals.append(OpcUaSignal(node, signal))
        _unique([s.node for s in signals], f"{where} node")
        connectors.append(
            OpcUaConfig(
                name=name,
                endpoint=endpoint,
                security=security,
                certificate=certificate,
                private_key=private_key,
                server_certificate=server_certificate,
                application_uri=app_uri,
                username=username,
                password_file=password_file,
                publishing_interval_ms=interval,
                signals=tuple(signals),
            )
        )
    return tuple(connectors)


def _signal(value: object, where: str) -> str:
    if not isinstance(value, str) or not SIGNAL_PATTERN.match(value):
        raise ConfigError(
            f"{where}: signal {value!r} must be a Tiles signal ID: lower-case letters, digits, "
            "dot, dash or underscore, e.g. press1.temperature"
        )
    return value


def _topic_filter(topic: str, where: str) -> None:
    """MQTT wildcards: + stands for one whole level, and # only for the whole last level."""
    levels = topic.split("/")
    for i, level in enumerate(levels):
        if ("+" in level and level != "+") or ("#" in level and (level != "#" or i != len(levels) - 1)):
            raise ConfigError(
                f"{where}: topic {topic!r} misplaces a wildcard: + must be a whole level and # the whole last level"
            )


def _mqtt(raw: object, base: Path, need_topics: bool) -> tuple[MqttConfig, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list) or not all(isinstance(t, dict) for t in raw):
        raise ConfigError("[[mqtt]] must be a list of tables (write each broker as [[mqtt]])")
    keys = {
        "name",
        "broker",
        "allow_unsecured",
        "ca_file",
        "client_certificate",
        "client_key",
        "username",
        "password_file",
        "client_id",
        "qos",
        "topics",
    }
    connectors: list[MqttConfig] = []
    for table in raw:
        name = table.get("name")
        if not isinstance(name, str) or not NAME_PATTERN.match(name):
            raise ConfigError("each [[mqtt]] needs a name: letters, digits, dot, dash or underscore; up to 63")
        where = f"[[mqtt]] {name}"
        _known(table, where, keys)
        broker = table.get("broker")
        parts = urlsplit(broker) if isinstance(broker, str) else None
        if parts is None or parts.scheme not in {"mqtts", "mqtt"} or not parts.hostname:
            raise ConfigError(f'{where}: broker must be an mqtts:// address, e.g. "mqtts://broker.plant.local:8883"')
        try:
            port = parts.port or (8883 if parts.scheme == "mqtts" else 1883)
        except ValueError:
            raise ConfigError(f"{where}: broker has an invalid port: {broker!r}") from None
        tls = parts.scheme == "mqtts"
        if not tls and table.get("allow_unsecured") is not True:
            raise ConfigError(
                f"{where}: mqtt:// sends plant data unencrypted; use mqtts://, "
                "or set allow_unsecured = true as well if that is really intended"
            )

        def path(key: str, table: dict[str, Any] = table, where: str = where) -> Path | None:
            value = table.get(key)
            if value is None:
                return None
            if not isinstance(value, str) or not value:
                raise ConfigError(f"{where}: {key} must be a file path")
            return base / value

        ca_file, client_certificate, client_key = path("ca_file"), path("client_certificate"), path("client_key")
        if (client_certificate is None) != (client_key is None):
            raise ConfigError(f"{where}: set client_certificate and client_key together")
        if not tls and (ca_file or client_certificate):
            raise ConfigError(f"{where}: ca_file and client certificates need an mqtts:// broker")
        username = table.get("username")
        if username is not None and (not isinstance(username, str) or not username):
            raise ConfigError(f"{where}: username must be text")
        password_file = path("password_file")
        if (username is None) != (password_file is None):
            raise ConfigError(f"{where}: set username and password_file together")
        if username is not None and not tls:
            raise ConfigError(f"{where}: a username and password need mqtts://; without it they travel in clear")
        # MQTT 3.1.1 brokers need only accept IDs of 1-23 letters and digits: the default fits, and
        # stays the same for this host and connector, so the broker recognises a reconnect.
        default_id = "tiles" + hashlib.sha256(f"{socket.gethostname()}/{name}".encode()).hexdigest()[:18]
        client_id = table.get("client_id", default_id)
        if not isinstance(client_id, str) or not 1 <= len(client_id) <= 128:
            raise ConfigError(f"{where}: client_id must be text, up to 128 characters")
        qos = table.get("qos", 1)
        if qos not in (0, 1) or isinstance(qos, bool):
            raise ConfigError(f"{where}: qos must be 0 or 1")

        raw_topics = table.get("topics", [])
        if not isinstance(raw_topics, list) or (need_topics and not raw_topics):
            raise ConfigError(f"{where}: list what to read as [[mqtt.topics]] with topic, format and signal(s)")
        topics: list[MqttTopic] = []
        for t in raw_topics:
            if not isinstance(t, dict):
                raise ConfigError(f"{where}: each [[mqtt.topics]] must be a table")
            _known(
                t,
                f"{where} [[mqtt.topics]]",
                {
                    "topic",
                    "format",
                    "signal",
                    "value_path",
                    "time_path",
                    "unit_path",
                    "metrics",
                    "unit_property",
                },
            )
            topic, fmt = t.get("topic"), t.get("format", "json")
            if not isinstance(topic, str) or not topic or len(topic) > 1024 or "\0" in topic:
                raise ConfigError(f'{where}: each topic needs a topic, e.g. topic = "plant/press1/temperature"')
            if fmt not in MQTT_FORMATS:
                raise ConfigError(f"{where}: format must be one of {', '.join(MQTT_FORMATS)}")
            _topic_filter(topic, where)
            wildcard = "+" in topic or "#" in topic
            if fmt == "sparkplug":
                metrics = t.get("metrics")
                if not isinstance(metrics, dict) or not metrics:
                    raise ConfigError(
                        f'{where}: a sparkplug topic needs metrics = {{ "Press1/Temperature" = "press1.temperature" }}'
                    )
                if t.keys() & {"signal", "value_path", "time_path", "unit_path"}:
                    raise ConfigError(f"{where}: a sparkplug topic maps metrics; signal and paths don't apply")
                if not topic.startswith("spBv1.0/"):
                    raise ConfigError(f"{where}: sparkplug topics start with spBv1.0/, e.g. spBv1.0/plant/+/edge-1/#")
                mapped = {str(k): _signal(v, where) for k, v in metrics.items()}
                unit_property = t.get("unit_property", UNIT_PROPERTY)
                if not isinstance(unit_property, str) or not unit_property:
                    raise ConfigError(f"{where}: unit_property must be the name of a metric property")
                topics.append(MqttTopic(topic, fmt, None, "value", None, mapped, unit_property=unit_property))
                continue
            if wildcard:
                raise ConfigError(
                    f"{where}: topic {topic!r} has a wildcard, but a {fmt} topic carries one signal; "
                    'list each topic, or use format = "sparkplug"'
                )
            if "metrics" in t:
                raise ConfigError(f"{where}: metrics apply to sparkplug topics only")
            if "unit_property" in t:
                raise ConfigError(
                    f"{where}: unit_property applies to sparkplug topics only; a json topic has unit_path"
                )
            for key in ("value_path", "time_path", "unit_path"):
                v = t.get(key)
                if v is not None and (not isinstance(v, str) or not v or fmt == "value"):
                    raise ConfigError(f"{where}: {key} must be a dotted key path, e.g. data.temp (json topics only)")
            value_path, time_path = t.get("value_path", "value"), t.get("time_path")
            topics.append(
                MqttTopic(topic, fmt, _signal(t.get("signal"), where), value_path, time_path, {}, t.get("unit_path"))
            )
        _unique([t.topic for t in topics], f"{where} topic")
        connectors.append(
            MqttConfig(
                name=name,
                host=parts.hostname,
                port=port,
                tls=tls,
                ca_file=ca_file,
                client_certificate=client_certificate,
                client_key=client_key,
                username=username,
                password_file=password_file,
                client_id=client_id,
                qos=qos,
                topics=tuple(topics),
            )
        )
    return tuple(connectors)


def _int(table: dict[str, Any], key: str, default: int, low: int, high: int, where: str) -> int:
    value = table.get(key, default)
    if not isinstance(value, int) or isinstance(value, bool) or not low <= value <= high:
        raise ConfigError(f"{where}: {key} must be a whole number from {low} to {high}")
    return value


def _column(value: object, key: str, where: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 128:
        raise ConfigError(f"{where}: {key} must be a column name")
    return value


def _read_only_query(query: object, where: str) -> str:
    """One SELECT (or WITH … SELECT) with :watermark once. The agent never writes to plant
    systems (ADR 003); it also runs every query in a transaction it rolls back."""
    if not isinstance(query, str) or not query.strip():
        raise ConfigError(f"{where}: query must be a SELECT, e.g. SELECT … WHERE id > :watermark ORDER BY id")
    text = query.strip().rstrip(";").strip()
    first = re.sub(r"^(\s|--[^\n]*\n|/\*.*?\*/)*", "", text, flags=re.S).split(None, 1)[0].upper()
    if first not in ("SELECT", "WITH"):
        raise ConfigError(f"{where}: query must be a SELECT (or WITH … SELECT); the agent only reads")
    if ";" in text:
        raise ConfigError(f"{where}: query must be a single statement")
    if len(WATERMARK_PARAM.findall(text)) != 1:
        raise ConfigError(
            f"{where}: query must use :watermark exactly once, e.g. WHERE id > :watermark ORDER BY id; "
            "it is where the previous poll stopped"
        )
    return text


# An identifier, plain or quoted ("x", [x], `x`), optionally qualified: t.id, "q"."id"
_IDENT = r'(?:[\w$]+|"[^"]+"|\[[^\]]+\]|`[^`]+`)'
_ORDER_KEY = re.compile(rf"\s*({_IDENT}(?:\s*\.\s*{_IDENT})*)\s*(\w+)?", re.S)


def _ordered_by(query: str, watermark: str, where: str) -> None:
    """The query's last ORDER BY must start with the watermark column, ascending. Otherwise a batch
    could end on a large watermark while smaller ones wait beyond it, and those would be skipped."""
    clean = re.sub(r"--[^\n]*|/\*.*?\*/|'(?:[^']|'')*'", " ", query, flags=re.S)  # comments, text
    found = list(re.finditer(r"\border\s+by\b", clean, flags=re.I))
    key = _ORDER_KEY.match(clean, found[-1].end()) if found else None
    column = re.split(r"\s*\.\s*", key.group(1))[-1].strip('"[]`') if key else ""
    if column.casefold() != watermark.casefold() or (key and (key.group(2) or "").upper() == "DESC"):
        raise ConfigError(
            f"{where}: query must end with ORDER BY {watermark} (ascending, before any other column), "
            "so no row is skipped"
        )


def _sql_queries(raw: object, where: str, need: bool) -> tuple[SqlQuery, ...]:
    if not isinstance(raw, list) or (need and not raw) or not all(isinstance(q, dict) for q in raw):
        raise ConfigError(f"{where}: list what to read as [[sql.queries]] with name, query, watermark and signals")
    queries: list[SqlQuery] = []
    for q in raw:
        name = q.get("name")
        if not isinstance(name, str) or not NAME_PATTERN.match(name):
            raise ConfigError(f"{where}: each [[sql.queries]] needs a name: letters, digits, dot, dash or underscore")
        here = f"{where} query {name}"
        _known(
            q,
            here,
            {
                "name",
                "query",
                "watermark",
                "start",
                "time",
                "columns",
                "signal_column",
                "value_column",
                "unit_column",
                "signals",
            },
        )
        watermark = _column(q.get("watermark"), "watermark", here)
        start = q.get("start")
        if isinstance(start, bool) or not isinstance(start, int | str | datetime):
            raise ConfigError(
                f"{here}: start is where the first poll begins, written as the watermark column holds it: "
                "a number (start = 0) or a date-time (start = 2026-01-01T00:00:00Z)"
            )
        columns = q.get("columns", {})
        long_keys = [k for k in ("signal_column", "value_column", "signals") if k in q]
        if not isinstance(columns, dict) or (bool(columns) == bool(long_keys)):
            raise ConfigError(
                f'{here}: map columns to signals with columns = {{ temperature = "press1.temperature" }}, '
                'or rows to signals with signal_column, value_column and signals = { "TT-101" = "press1.temperature" }'
            )
        signals = q.get("signals", {})
        if long_keys and (len(long_keys) != 3 or not isinstance(signals, dict) or not signals):
            raise ConfigError(f"{here}: set signal_column, value_column and signals together")
        unit_column = q.get("unit_column")
        if unit_column is not None and not long_keys:
            raise ConfigError(f"{here}: unit_column goes with signal_column: a unit in each row, for that row's signal")
        query = _read_only_query(q.get("query"), here)
        _ordered_by(query, watermark, here)
        queries.append(
            SqlQuery(
                name=name,
                query=query,
                watermark=watermark,
                start=start,
                time=_column(q.get("time", watermark), "time", here),
                columns={_column(k, "columns", here): _signal(v, here) for k, v in columns.items()},
                signal_column=_column(q["signal_column"], "signal_column", here) if long_keys else None,
                value_column=_column(q["value_column"], "value_column", here) if long_keys else None,
                signals={str(k): _signal(v, here) for k, v in signals.items()},
                unit_column=None if unit_column is None else _column(unit_column, "unit_column", here),
            )
        )
    _unique([q.name for q in queries], f"{where} query name")
    return tuple(queries)


def _sql(raw: object, base: Path, need_queries: bool) -> tuple[SqlConfig, ...]:
    if raw is None:
        return ()
    if not isinstance(raw, list) or not all(isinstance(t, dict) for t in raw):
        raise ConfigError("[[sql]] must be a list of tables (write each database as [[sql]])")
    keys = {
        "name",
        "engine",
        "host",
        "port",
        "database",
        "path",
        "username",
        "password_file",
        "tls",
        "allow_unsecured",
        "ca_file",
        "poll_seconds",
        "max_rows",
        "timeout_seconds",
        "timezone",
        "queries",
    }
    connectors: list[SqlConfig] = []
    for table in raw:
        name = table.get("name")
        if not isinstance(name, str) or not NAME_PATTERN.match(name):
            raise ConfigError("each [[sql]] needs a name: letters, digits, dot, dash or underscore; up to 63")
        where = f"[[sql]] {name}"
        _known(table, where, keys)
        engine = table.get("engine")
        if engine not in SQL_ENGINES:
            raise ConfigError(f"{where}: engine must be one of {', '.join(SQL_ENGINES)}")

        def path(key: str, table: dict[str, Any] = table, where: str = where) -> Path | None:
            value = table.get(key)
            if value is None:
                return None
            if not isinstance(value, str) or not value:
                raise ConfigError(f"{where}: {key} must be a file path")
            return base / value

        db_path, password_file, ca_file = path("path"), path("password_file"), path("ca_file")
        host, database, username = table.get("host"), table.get("database"), table.get("username")
        tls = table.get("tls", True)
        if not isinstance(tls, bool):
            raise ConfigError(f"{where}: tls must be true or false")
        if engine == "sqlite":
            network = [
                k for k in ("host", "port", "database", "username", "password_file", "tls", "ca_file") if k in table
            ]
            if network:
                raise ConfigError(f"{where}: a sqlite database is a file: set path, not {', '.join(network)}")
            if db_path is None:
                raise ConfigError(f'{where}: path is required for sqlite, e.g. path = "/data/quality.sqlite"')
        else:
            if db_path is not None:
                raise ConfigError(f"{where}: path is for sqlite; a {engine} database has host and database")
            for key, value in (("host", host), ("database", database), ("username", username)):
                if not isinstance(value, str) or not value or len(value) > 255:
                    raise ConfigError(f"{where}: {key} is required")
            if password_file is None:
                raise ConfigError(f"{where}: password_file is required (a file holding the database user's password)")
            if not tls and table.get("allow_unsecured") is not True:
                raise ConfigError(
                    f"{where}: tls = false sends plant data and the password unencrypted; "
                    "set allow_unsecured = true as well if that is really intended"
                )
            if ca_file is not None and (engine != "postgresql" or not tls):
                raise ConfigError(
                    f"{where}: ca_file applies to postgresql over TLS; for sqlserver, add the CA to the "
                    "system's trusted certificates (see README)"
                )
        port = _int(table, "port", SQL_ENGINES[engine] or 1, 1, 65535, where)
        timezone = table.get("timezone", "UTC")
        try:
            zone = zoneinfo.ZoneInfo(str(timezone))
        except (zoneinfo.ZoneInfoNotFoundError, ValueError):
            raise ConfigError(
                f"{where}: timezone {timezone!r} isn't a known time zone, e.g. UTC or Europe/Berlin "
                "(if no zone is known at all, install the tzdata package)"
            ) from None
        connectors.append(
            SqlConfig(
                name=name,
                engine=engine,
                host=host if engine != "sqlite" else None,
                port=port,
                database=database if engine != "sqlite" else None,
                path=db_path,
                username=username if engine != "sqlite" else None,
                password_file=password_file,
                tls=tls and engine != "sqlite",
                ca_file=ca_file,
                poll_seconds=_int(table, "poll_seconds", 60, 1, 86400, where),
                max_rows=_int(table, "max_rows", 10000, 10, 1_000_000, where),
                timeout_seconds=_int(table, "timeout_seconds", 60, 1, 3600, where),
                timezone=zone,
                queries=_sql_queries(table.get("queries", []), where, need_queries),
            )
        )
    return tuple(connectors)


def _unique(values: list[str], what: str) -> None:
    seen: set[str] = set()
    for v in values:
        if v in seen:
            raise ConfigError(f"{what} {v!r} appears more than once")
        seen.add(v)


def load(path: Path, env: dict[str, str] | None = None, *, setup: bool = False) -> Config:
    """Reads and checks the config. setup=True is for the connector setup commands, which never
    call Tiles and come before the signal mapping: they need neither the token nor any signals."""
    env = dict(os.environ) if env is None else env
    try:
        data = tomllib.loads(path.read_text())
    except OSError as e:
        raise ConfigError(f"can't read {path}: {e.strerror}") from None
    except tomllib.TOMLDecodeError as e:
        raise ConfigError(f"{path} is not valid TOML: {e}") from None
    _known(data, "the top level", {"tiles", "agent", "opcua", "mqtt", "sql"})
    tiles, agent = _table(data, "tiles"), _table(data, "agent")
    _known(tiles, "[tiles]", {"url", "token_file", "ca_file", "timeout_seconds"})
    _known(agent, "[agent]", {"heartbeat_seconds", "buffer_path", "buffer_max_samples"})
    base = path.parent

    ca_file = None
    if tiles.get("ca_file"):
        ca_file = base / str(tiles["ca_file"])
        if not ca_file.is_file():
            raise ConfigError(f"[tiles] ca_file {ca_file} doesn't exist")
        try:
            ssl.create_default_context().load_verify_locations(cafile=str(ca_file))
        except (ssl.SSLError, OSError) as e:
            raise ConfigError(f"[tiles] ca_file {ca_file} holds no usable PEM certificate: {e}") from None

    heartbeat = agent.get("heartbeat_seconds", 30)
    if not isinstance(heartbeat, int) or isinstance(heartbeat, bool) or not 5 <= heartbeat <= 3600:
        raise ConfigError("[agent] heartbeat_seconds must be a whole number from 5 to 3600")
    buffer_path = agent.get("buffer_path", "/var/lib/tiles-edge/buffer.sqlite")
    if not isinstance(buffer_path, str) or not buffer_path:
        raise ConfigError("[agent] buffer_path must be a file path")
    buffer_max = agent.get("buffer_max_samples", 20_000_000)
    if not isinstance(buffer_max, int) or isinstance(buffer_max, bool) or not 1000 <= buffer_max <= 1_000_000_000:
        raise ConfigError("[agent] buffer_max_samples must be a whole number from 1000 to 1000000000")
    timeout = tiles.get("timeout_seconds", 10)
    if not isinstance(timeout, int | float) or isinstance(timeout, bool) or not 1 <= timeout <= 120:
        raise ConfigError("[tiles] timeout_seconds must be a number from 1 to 120")

    config = Config(
        url=_url(tiles.get("url")),
        token="" if setup else _token(tiles, base, env),
        ca_file=ca_file,
        heartbeat_seconds=heartbeat,
        timeout_seconds=float(timeout),
        buffer_path=base / buffer_path,
        buffer_max_samples=buffer_max,
        opcua=_opcua(data.get("opcua"), base, need_signals=not setup),
        mqtt=_mqtt(data.get("mqtt"), base, need_topics=not setup),
        sql=_sql(data.get("sql"), base, need_queries=not setup),
    )
    _connectors(config)
    return config


def _connectors(config: Config) -> None:
    """Checks that hold across all connectors."""
    names = [c.name for c in config.opcua] + [c.name for c in config.mqtt] + [c.name for c in config.sql]
    if len(names) > MAX_CONNECTORS:
        raise ConfigError(
            f"at most {MAX_CONNECTORS} connectors per agent (Tiles takes that many in a heartbeat); "
            "split them over several agents"
        )
    _unique(names, "connector name")
    _unique(
        [s.signal for c in config.opcua for s in c.signals]
        + [s for c in config.mqtt for s in c.signals]
        + [s for c in config.sql for s in c.signals],
        "signal",
    )
