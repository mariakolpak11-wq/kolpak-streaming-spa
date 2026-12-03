import sqlite3
import tempfile
import unittest
from pathlib import Path

from app import create_app

SAMPLE = dict(title="Лекция о WebRTC", description="Проверка поиска", category="Образование")


class StreamTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.database = Path(self.temp.name) / "test.db"
        self.app = create_app(dict(TESTING=True, DATABASE=self.database))
        self.host = self.app.test_client()
        self.guest = self.app.test_client()

    def register(self, client, email="host@example.test"):
        return client.post("/api/register", json=dict(name="Ведущий", email=email, password="Course-Test-2026"))

    def create_stream(self):
        self.register(self.host)
        response = self.host.post("/api/streams", json=SAMPLE)
        self.assertEqual(response.status_code, 201)
        return "/api/streams/" + str(response.json["id"])

    def test_password_is_hashed_and_email_is_unique(self):
        self.assertEqual(self.register(self.host).status_code, 201)
        self.assertEqual(self.register(self.guest, "HOST@example.test").status_code, 409)
        with sqlite3.connect(self.database) as db:
            value = db.execute("SELECT password_hash FROM users").fetchone()[0]
        self.assertTrue(value.startswith("scrypt:"))
        self.assertNotIn("Course-Test-2026", value)

    def test_login_and_logout(self):
        self.register(self.host)
        self.assertEqual(self.guest.post("/api/login", json=dict(email="host@example.test", password="wrong")).status_code, 401)
        self.assertEqual(self.guest.post("/api/login", json=dict(email="host@example.test", password="Course-Test-2026")).status_code, 200)
        self.assertEqual(self.guest.get("/api/me").json["user"]["role"], "host")
        self.guest.post("/api/logout", json={})
        self.assertIsNone(self.guest.get("/api/me").json["user"])

    def test_crud_and_ownership(self):
        path = self.create_stream()
        self.assertEqual(self.guest.get(path).status_code, 200)
        self.assertEqual(self.guest.post("/api/streams", json=SAMPLE).status_code, 401)
        self.register(self.guest, "other@example.test")
        self.assertEqual(self.guest.patch(path, json=SAMPLE).status_code, 403)
        self.assertEqual(self.host.patch(path, json={**SAMPLE, "title": "Семинар WebRTC"}).json["title"], "Семинар WebRTC")
        self.assertEqual(self.host.delete(path, json={}).status_code, 200)
        self.assertEqual(self.guest.get(path).status_code, 404)

    def test_search_filter_and_pagination(self):
        self.create_stream()
        for index in range(6):
            self.host.post("/api/streams", json={**SAMPLE, "title": f"Лекция №{index}"})
        result = self.guest.get("/api/streams", query_string=dict(q="ЛЕКЦИЯ", page=2, status="planned")).json
        self.assertEqual(result["total"], 7)
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(self.guest.get("/api/streams?page=0").status_code, 400)
        self.assertEqual(self.guest.get("/api/streams?category=События").json["total"], 0)

    def test_invalid_input_and_origin(self):
        self.register(self.host)
        self.assertEqual(self.host.post("/api/streams", json={**SAMPLE, "category": "X"}).status_code, 400)
        self.assertEqual(self.host.post("/api/streams", json=SAMPLE, headers={"Origin": "https://example.test"}).status_code, 403)
        self.assertEqual(self.host.post("/api/streams", data={"title": "A"}).status_code, 415)

    def test_live_and_signaling(self):
        path = self.create_stream()
        self.assertEqual(self.guest.post(path+"/signal", json={"action": "join"}).status_code, 409)
        key = self.host.post(path+"/live", json={"action": "start"}).json["key"]
        self.assertEqual(self.host.delete(path, json={}).status_code, 409)
        viewer = self.guest.post(path+"/signal", json={"action": "join"}).json["key"]
        self.assertEqual(self.host.get(path+"/signal", query_string=dict(action="host", key=key)).json["viewers"], 1)
        offer = {"type": "offer", "sdp": "stub"}
        payload = dict(action="offer", key=key, viewer=viewer, sdp=offer)
        self.assertEqual(self.guest.post(path+"/signal", json=payload).status_code, 401)
        self.assertEqual(self.host.post(path+"/signal", json=payload).status_code, 200)
        self.assertEqual(self.guest.get(path+"/signal", query_string=dict(action="viewer", viewer=viewer)).json["offer"], offer)
        self.assertEqual(self.host.post(path+"/live", json={"action": "stop"}).status_code, 200)
        self.assertEqual(self.guest.get(path).json["status"], "ended")

    def test_admin_can_moderate_but_cannot_host_another_stream(self):
        path = self.create_stream()
        self.register(self.guest, "admin@example.test")
        self.assertEqual(self.guest.get("/api/streams?scope=all").status_code, 403)
        with sqlite3.connect(self.database) as db:
            db.execute("UPDATE users SET role='admin' WHERE email='admin@example.test'")
        self.assertEqual(self.guest.get("/api/streams?scope=all").json["total"], 1)
        self.assertEqual(self.guest.post(path+"/live", json={"action": "start"}).status_code, 403)
        self.assertEqual(self.guest.patch(path, json=SAMPLE).status_code, 200)
        self.assertEqual(self.guest.delete(path, json={}).status_code, 200)

    def test_jpeg_fallback_requires_the_host_key_and_delivers_latest_frame(self):
        path = self.create_stream()
        key = self.host.post(path+"/live", json={"action": "start"}).json["key"]
        viewer = self.guest.post(path+"/signal", json={"action": "join"}).json["key"]
        frame = {"action": "frame", "key": key, "frame": "data:image/jpeg;base64,/9j/2Q=="}
        self.assertEqual(self.guest.post(path+"/signal", json=frame).status_code, 401)
        self.assertEqual(self.host.post(path+"/signal", json={**frame, "key": "wrong"}).status_code, 403)
        self.assertEqual(self.host.post(path+"/signal", json={**frame, "frame": "data:image/svg+xml;base64,AAAA"}).status_code, 400)
        for number in (1, 2):
            self.assertEqual(self.host.post(path+"/signal", json=frame).status_code, 200)
            result = self.guest.get(path+"/signal", query_string=dict(action="frame", viewer=viewer)).json
            self.assertEqual(result, {"frame": frame["frame"], "frame_id": number})
