import json
import os
import re
import secrets
import sqlite3
import time
from functools import wraps
from pathlib import Path
from threading import RLock

from flask import Flask, abort, g, jsonify, request, session
from werkzeug.security import check_password_hash, generate_password_hash

ROOT = Path(__file__).parent
CATEGORIES = ("Образование", "Технологии", "События")


def create_app(config=None):
    app = Flask(__name__, static_url_path="/static")
    app.config.update(
        SECRET_KEY=os.getenv("SECRET_KEY") or secrets.token_hex(32),
        DATABASE=os.getenv("DATABASE", str(ROOT / "stream.db")),
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=os.getenv("COOKIE_SECURE") == "1",
        MAX_CONTENT_LENGTH=96 * 1024,
    )
    app.config.update(config or {})
    rooms = {}
    lock = RLock()

    def db():
        if "db" not in g:
            g.db = sqlite3.connect(app.config["DATABASE"])
            g.db.row_factory = sqlite3.Row
            g.db.execute("PRAGMA foreign_keys = ON")
        return g.db

    @app.teardown_appcontext
    def close(_):
        if "db" in g:
            g.db.close()

    with app.app_context():
        db().executescript((ROOT / "schema.sql").read_text())
        db().execute("UPDATE streams SET status='ended' WHERE status='live'")
        db().commit()

    def row(query, args=()):
        value = db().execute(query, args).fetchone()
        return dict(value) if value else None

    def write(query, args=()):
        cursor = db().execute(query, args)
        db().commit()
        return cursor.lastrowid

    def data():
        value = request.get_json()
        if not isinstance(value, dict):
            abort(400, "Ожидается объект JSON")
        return value

    def field(body, key, limit, minimum=0, strip=True):
        value = body.get(key, "")
        if not isinstance(value, str):
            abort(400, f"Неверное поле: {key}")
        value = value.strip() if strip else value
        if not minimum <= len(value) <= limit:
            abort(400, f"Поле {key}: от {minimum} до {limit} символов")
        return value

    @app.before_request
    def load_user():
        if request.path.startswith("/api/") and request.method in {"POST", "PATCH", "DELETE"}:
            if not request.is_json:
                abort(415, "Требуется JSON")
            if request.headers.get("Origin", request.host_url.rstrip("/")) != request.host_url.rstrip("/"):
                abort(403, "Источник запроса запрещён")
        g.user = row("SELECT id,name,email,role FROM users WHERE id=?", (session["user"],)) if "user" in session else None

    @app.after_request
    def headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = "default-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'"
        if request.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    for code in (400, 401, 403, 404, 405, 409, 413, 415, 429):
        app.register_error_handler(code, lambda error: (jsonify(error=error.description), error.code))

    def logged(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            if not g.user:
                abort(401, "Войдите в аккаунт")
            return fn(*args, **kwargs)
        return wrapper

    def stream(stream_id):
        item = row("""SELECT s.*, u.name AS owner FROM streams s
                      JOIN users u ON u.id=s.owner_id WHERE s.id=?""", (stream_id,))
        if not item:
            abort(404, "Трансляция не найдена")
        return item

    def owner(item, admin=True):
        if not g.user:
            abort(401, "Войдите в аккаунт")
        if g.user["id"] != item["owner_id"] and not (admin and g.user["role"] == "admin"):
            abort(403, "Нет прав для этого действия")

    def reap():
        now = time.monotonic()
        for stream_id, room in list(rooms.items()):
            if now - room["seen"] > 30:
                write("UPDATE streams SET status='ended' WHERE id=?", (stream_id,))
                del rooms[stream_id]
            else:
                for key, viewer in list(room["viewers"].items()):
                    if now - viewer["seen"] > 25:
                        del room["viewers"][key]
                        room["host"].setdefault(key, {})["gone"] = True

    @app.get("/")
    def index():
        return app.send_static_file("index.html")

    @app.get("/api/me")
    def me():
        return jsonify(user=g.user)

    @app.post("/api/register")
    def register():
        body = data()
        name = field(body, "name", 60, 2)
        email = field(body, "email", 254, 5).lower()
        password = field(body, "password", 128, 8, strip=False)
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
            abort(400, "Проверьте адрес электронной почты")
        try:
            user_id = write("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)",
                            (name, email, generate_password_hash(password)))
        except sqlite3.IntegrityError:
            abort(409, "Аккаунт с таким адресом уже существует")
        session.clear()
        session["user"] = user_id
        return jsonify(id=user_id), 201

    @app.post("/api/login")
    def login():
        body = data()
        email = field(body, "email", 254).lower()
        password = field(body, "password", 128, strip=False)
        account = row("SELECT * FROM users WHERE email=?", (email,))
        if not account or not check_password_hash(account["password_hash"], password):
            abort(401, "Неверная почта или пароль")
        session.clear()
        session["user"] = account["id"]
        return jsonify(ok=True)

    @app.post("/api/logout")
    def logout():
        session.clear()
        return jsonify(ok=True)

    @app.get("/api/streams")
    def listing():
        with lock:
            reap()
        filters, values = [], []
        query = request.args.get("q", "")[:100].casefold()
        for key in ("status", "category"):
            if request.args.get(key):
                filters.append(f"s.{key}=?")
                values.append(request.args[key])
        scope = request.args.get("scope")
        if scope:
            if not g.user:
                abort(401, "Войдите в аккаунт")
            if scope == "mine":
                filters.append("s.owner_id=?")
                values.append(g.user["id"])
            elif scope != "all" or g.user["role"] != "admin":
                abort(403, "Доступ запрещён")
        try:
            page = int(request.args.get("page", 1))
            if not 1 <= page <= 100000:
                raise ValueError
        except ValueError:
            abort(400, "Неверная страница")
        if query:
            db().create_function("casefold", 1, str.casefold, deterministic=True)
            filters.append("(instr(casefold(s.title), ?) > 0 OR instr(casefold(s.description), ?) > 0)")
            values += [query, query]
        where = " WHERE " + " AND ".join(filters) if filters else ""
        count = row("SELECT count(*) AS total FROM streams s" + where, values)["total"]
        items = db().execute("""SELECT s.*,u.name AS owner FROM streams s JOIN users u ON u.id=s.owner_id"""
                             + where + " ORDER BY (s.status='live') DESC, s.id DESC LIMIT 6 OFFSET ?",
                             (*values, (page - 1) * 6)).fetchall()
        return jsonify(items=[dict(item) for item in items], total=count, page=page, page_size=6)

    def form():
        body = data()
        category = field(body, "category", 40)
        if category not in CATEGORIES:
            abort(400, "Выберите категорию")
        return field(body, "title", 100, 3), field(body, "description", 500), category

    @app.post("/api/streams")
    @logged
    def create():
        stream_id = write("INSERT INTO streams(title,description,category,owner_id) VALUES(?,?,?,?)",
                          (*form(), g.user["id"]))
        return jsonify(stream(stream_id)), 201

    @app.get("/api/streams/<int:stream_id>")
    def details(stream_id):
        with lock:
            reap()
            return jsonify(stream(stream_id))

    @app.patch("/api/streams/<int:stream_id>")
    def update(stream_id):
        owner(stream(stream_id))
        write("UPDATE streams SET title=?,description=?,category=? WHERE id=?", (*form(), stream_id))
        return jsonify(stream(stream_id))

    @app.delete("/api/streams/<int:stream_id>")
    def delete(stream_id):
        with lock:
            reap()
            item = stream(stream_id)
            owner(item)
            if item["status"] == "live":
                abort(409, "Сначала завершите эфир")
            write("DELETE FROM streams WHERE id=?", (stream_id,))
        return jsonify(ok=True)

    @app.post("/api/streams/<int:stream_id>/live")
    def live(stream_id):
        with lock:
            reap()
            item = stream(stream_id)
            action = data().get("action")
            owner(item, admin=action == "stop")
            if action == "start" and item["status"] != "live":
                write("UPDATE streams SET status='live' WHERE id=?", (stream_id,))
                rooms[stream_id] = {"seen": time.monotonic(), "host": {}, "viewers": {},
                                    "key": secrets.token_hex(16), "frame": None, "frame_id": 0}
                return jsonify(key=rooms[stream_id]["key"])
            if action == "stop" and item["status"] == "live":
                write("UPDATE streams SET status='ended' WHERE id=?", (stream_id,))
                rooms.pop(stream_id, None)
                return jsonify(ok=True)
            abort(409, "Действие недоступно в текущем состоянии")

    @app.route("/api/streams/<int:stream_id>/signal", methods=["GET", "POST"])
    def signal(stream_id):
        with lock:
            reap()
            room = rooms.get(stream_id)
            if not room:
                abort(409, "Эфир завершён или ещё не начался")
            body = data() if request.method == "POST" else request.args
            action = body.get("action")
            now = time.monotonic()
            viewers = room["viewers"]
            if action in ("host", "offer", "frame") and (action != "frame" or request.method == "POST"):
                owner(stream(stream_id), admin=False)
                if body.get("key") != room["key"]:
                    abort(403, "Студия открыта в другом окне")
                room["seen"] = now
            if action == "frame" and request.method == "POST":
                frame = field(body, "frame", 80000, 25, strip=False)
                if not re.fullmatch(r"data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}", frame):
                    abort(400, "Недопустимый формат кадра")
                room["frame"] = frame
                room["frame_id"] += 1
                return jsonify(ok=True)
            if action == "join" and request.method == "POST":
                if len(viewers) >= 8:
                    abort(429, "Достигнут предел зрителей")
                key = secrets.token_hex(16)
                viewers[key] = {"seen": now, "offer": None}
                room["host"][key] = {"join": True}
                return jsonify(key=key)
            if action == "host" and request.method == "GET":
                messages = room["host"]
                room["host"] = {}
                return jsonify(messages=messages, viewers=len(viewers))
            key = body.get("viewer")
            if not isinstance(key, str) or key not in viewers:
                abort(404, "Подключение зрителя истекло")
            viewer = viewers[key]
            if action in ("viewer", "frame") and request.method == "GET":
                viewer["seen"] = now
                if action == "frame":
                    return jsonify(frame=room["frame"], frame_id=room["frame_id"])
                return jsonify(offer=viewer["offer"])
            if action == "leave" and request.method == "POST":
                del viewers[key]
                room["host"].setdefault(key, {})["gone"] = True
                return jsonify(ok=True)
            if action in ("offer", "answer") and request.method == "POST":
                sdp = body.get("sdp")
                if not isinstance(sdp, dict) or sdp.get("type") != action or not isinstance(sdp.get("sdp"), str) or len(sdp["sdp"]) > 60000:
                    abort(400, "Некорректный SDP")
                if action == "offer":
                    viewer["offer"] = sdp
                else:
                    room["host"].setdefault(key, {})["answer"] = sdp
                return jsonify(ok=True)
            abort(400, "Неизвестная операция сигнализации")

    @app.cli.command("seed")
    def seed():
        password = os.environ.get("DEMO_PASSWORD")
        if not password or len(password) < 8:
            raise SystemExit("Задайте DEMO_PASSWORD длиной от 8 символов")
        samples = (("Медиастудия", "host@example.test", "host"),
                   ("Модератор", "admin@example.test", "admin"))
        for name, email, role in samples:
            if not row("SELECT id FROM users WHERE email=?", (email,)):
                write("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,?)",
                      (name, email, generate_password_hash(password), role))
        host_id = row("SELECT id FROM users WHERE email='host@example.test'")["id"]
        if not row("SELECT id FROM streams WHERE owner_id=?", (host_id,)):
            sql = (ROOT / "seed.sql").read_text()
            db().executescript(sql)

    return app
