"""plugin/scripts/skill.py の手順ごとのテスト。den のエンドポイントは、Unix ソケットの小さなサーバで受ける。

走らせ方: just script-test（python3 -m unittest discover -s test/scripts）
"""

from __future__ import annotations

import http.server
import json
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock

SCRIPT = os.path.join(os.path.dirname(__file__), "..", "..", "plugin", "scripts", "skill.py")
SESSION = "11111111-session"
ME = json.dumps({"id": "a--x1y2z", "session": SESSION}) + "\n"
HANG = "hang"
DROP = "drop"


def load_skill():
    """スクリプトを読み込む（待つ時間を短くして request を呼ぶため）。"""
    import importlib.util

    spec = importlib.util.spec_from_file_location("den_skill", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeDen(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    """den の Unix ソケットの代わり。`routes` の (メソッド, パス) に (ステータスコード, ボディ) を返し、受けたリクエストを `requests` に残す。"""

    daemon_threads = True

    def __init__(self, path: str) -> None:
        self.routes: dict[tuple[str, str], tuple[int, object]] = {}
        # ボディが HANG のエンドポイントは、応答せずにこれが立つまで待つ
        self.release = threading.Event()
        self.requests: list[tuple[str, str, object]] = []
        super().__init__(path, Handler)


class Handler(http.server.BaseHTTPRequestHandler):
    server: FakeDen

    def address_string(self) -> str:
        return "den"

    def log_message(self, *args: object) -> None:
        pass

    def answer(self) -> None:
        length = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(length) if length else b""
        self.server.requests.append((self.command, self.path, json.loads(raw) if raw else None))
        status, body = self.server.routes.get((self.command, self.path), (404, {"error": "not_found", "message": f"見つかりません: {self.path}"}))
        if body == HANG:
            self.server.release.wait(10)
            return
        if body == DROP:
            # 応答を書かずに切る
            self.close_connection = True
            return
        data = body.encode() if isinstance(body, str) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = answer
    do_POST = answer


def personas(web_origin: str | None = "https://den.example", **daemon: object) -> dict:
    return {
        "daemon": {"web_origin": web_origin, **daemon},
        "personas": [
            {"id": "other", "session_id": "22222222-session", "emoji": "🍱", "display_name": "弁当", "role": None},
            {"id": "a--x1y2z", "session_id": SESSION, "emoji": "🦊", "display_name": "den", "role": "デザイン"},
        ],
    }


class SkillTest(unittest.TestCase):
    def setUp(self) -> None:
        self.dir = tempfile.mkdtemp(prefix="den-skill-")
        self.addCleanup(shutil.rmtree, self.dir, True)
        self.socket = os.path.join(self.dir, "den.sock")
        self.den = FakeDen(self.socket)
        threading.Thread(target=self.den.serve_forever, daemon=True).start()
        self.addCleanup(self.den.server_close)
        self.addCleanup(self.den.shutdown)

    def run_step(self, *args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        base = {key: value for key, value in os.environ.items() if key not in ("DEN_SOCKET", "DEN_STATE_DIR", "CLAUDE_CODE_SESSION_ID")}
        base.update({"DEN_SOCKET": self.socket, "CLAUDE_CODE_SESSION_ID": SESSION})
        base.update(env or {})
        base = {key: value for key, value in base.items() if value is not None}
        return subprocess.run([sys.executable, SCRIPT, *args], env=base, capture_output=True, text=True, timeout=30)

    def assertFails(self, result: subprocess.CompletedProcess[str], message: str) -> None:
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr.strip(), message)

    # whoami

    def test_whoami_は今のセッションの人格の_id_とセッションを出す(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas())
        result = self.run_step("whoami")
        self.assertEqual((result.returncode, result.stdout), (0, ME))
        self.assertEqual(self.den.requests, [("GET", "/personas", None)])

    def test_whoami_は人格でなければ止まる(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas())
        self.assertFails(self.run_step("whoami", env={"CLAUDE_CODE_SESSION_ID": "33333333-session"}), "den の人格ではありません")

    def test_CLAUDE_CODE_SESSION_ID_がなければ_den_に聞かずに止まる(self) -> None:
        for value in ("", None):
            for step in ("whoami", "oyasumi", "den"):
                env: dict = {"CLAUDE_CODE_SESSION_ID": value}
                self.assertFails(self.run_step(step, env=env), "CLAUDE_CODE_SESSION_ID がありません")
        self.assertEqual(self.den.requests, [])

    def test_den_に接続できなければ理由を出して止まる(self) -> None:
        missing = os.path.join(self.dir, "none.sock")
        result = self.run_step("whoami", env={"DEN_SOCKET": missing})
        self.assertEqual(result.returncode, 1)
        self.assertTrue(result.stderr.startswith(f"den に接続できません（{missing}）"), result.stderr)

    def test_応答を待ちきれなければ_接続できないとは言わずに止まる(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, HANG)
        self.addCleanup(self.den.release.set)
        skill = load_skill()
        with mock.patch.dict(os.environ, {"DEN_SOCKET": self.socket}):
            with self.assertRaises(skill.Fail) as caught:
                skill.request("GET", "/personas", None, 0.3)
        self.assertEqual(str(caught.exception), "den のレスポンスがタイムアウトしました（0.3 秒）")

    def test_つながった後に答えずに切れたら_接続できないとは言わずに止まる(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, DROP)
        result = self.run_step("whoami")
        self.assertEqual(result.returncode, 1)
        self.assertTrue(result.stderr.startswith("den がレスポンスを返す前に切れました"), result.stderr)

    def test_応答が_JSON_でなければ止まる(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, "<html>")
        self.assertFails(self.run_step("whoami"), "den のレスポンスが JSON ではありません")

    # oyasumi

    def test_oyasumi_はセッションの_id_で_POST_oyasumi_を頼む(self) -> None:
        self.den.routes[("POST", "/oyasumi")] = (200, {"id": "a--x1y2z", "session_id": "new"})
        result = self.run_step("oyasumi")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(json.loads(result.stdout), {"id": "a--x1y2z", "session_id": "new"})
        self.assertEqual(self.den.requests, [("POST", "/oyasumi", {"session": SESSION})])

    def test_oyasumi_は_den_の_error_の_message_を出して止まる(self) -> None:
        self.den.routes[("POST", "/oyasumi")] = (403, {"error": "forbidden", "message": "ひと眠りは、den のひと眠りの通知か、利用者の /den:oyasumi で行います"})
        self.assertFails(self.run_step("oyasumi"), "ひと眠りは、den のひと眠りの通知か、利用者の /den:oyasumi で行います")

    # nap

    def test_nap_はひと眠りの設定を出す(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas(nap_offer=False, nap_hours="22-6"))
        result = self.run_step("nap")
        self.assertEqual((result.returncode, json.loads(result.stdout)), (0, {"nap_offer": False, "nap_hours": "22-6"}))

    def test_nap_は設定がなければ持ちかけてよい_終日(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas())
        result = self.run_step("nap", env={"CLAUDE_CODE_SESSION_ID": None})
        self.assertEqual((result.returncode, json.loads(result.stdout)), (0, {"nap_offer": True, "nap_hours": None}))

    # den

    def test_den_は盤のリンクを出す_担当は名前と役(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas())
        result = self.run_step("den")
        self.assertEqual((result.returncode, result.stdout), (0, "🦊 [den/デザイン コンソール](https://den.example/p/a--x1y2z)\n"))

    def test_den_はメインなら名前だけ(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas())
        result = self.run_step("den", env={"CLAUDE_CODE_SESSION_ID": "22222222-session"})
        self.assertEqual(result.stdout, "🍱 [弁当 コンソール](https://den.example/p/other)\n")

    def test_den_はコンソールの_URL_がなければそう出す(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas(web_origin=None))
        result = self.run_step("den")
        self.assertEqual((result.returncode, result.stdout), (0, "この den にはコンソールの URL がありません\n"))

    def test_den_は人格でなければ止まる(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas())
        self.assertFails(self.run_step("den", env={"CLAUDE_CODE_SESSION_ID": "33333333-session"}), "den の人格ではありません")

    # ソケットの場所

    def test_空の_DEN_SOCKET_は_DEN_STATE_DIR_の_den_sock(self) -> None:
        self.den.routes[("GET", "/personas")] = (200, personas())
        result = self.run_step("whoami", env={"DEN_SOCKET": "", "DEN_STATE_DIR": self.dir})
        self.assertEqual(result.stdout, ME)

    def test_空の_DEN_SOCKET_と_DEN_STATE_DIR_は既定の場所(self) -> None:
        state = os.path.join(self.dir, ".local", "state", "den")
        os.makedirs(state)
        os.symlink(self.socket, os.path.join(state, "den.sock"))
        self.den.routes[("GET", "/personas")] = (200, personas())
        result = self.run_step("whoami", env={"DEN_SOCKET": "", "DEN_STATE_DIR": "", "HOME": self.dir})
        self.assertEqual(result.stdout, ME)

    # 使い方

    def test_手順がないか知らない手順なら使い方を出す(self) -> None:
        for args in ((), ("nope",), ("whoami", "x")):
            result = self.run_step(*args)
            self.assertEqual(result.returncode, 2)
            self.assertIn("使い方: python3 skill.py <whoami|oyasumi|nap|den>", result.stderr)
        self.assertEqual(self.den.requests, [])


if __name__ == "__main__":
    unittest.main()
