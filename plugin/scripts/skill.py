"""den のスキルのサブコマンド。den の Unix ソケットと直接話す（python3 の標準ライブラリだけ）。

使い方: python3 skill.py <サブコマンド>

- whoami: 今のセッションの人格の id とセッションの id を JSON で出す（{"id", "session"}）。
- oyasumi: ひと眠りを頼む（POST /oyasumi）。
- nap: ひと眠りの設定を JSON で出す（{"nap_offer", "nap_hours"}）。
- den: 人格のコンソールのリンクを 1 行で出す。

人格は、環境変数 CLAUDE_CODE_SESSION_ID で den に聞く。
うまくいかなければ、理由を 1 行で標準エラーに出し、1 で終わる。
"""

from __future__ import annotations

import http.client
import json
import os
import socket
import sys

TIMEOUT = {"whoami": 20, "oyasumi": 180, "nap": 20, "den": 20}


class Fail(Exception):
    """理由を 1 行で出して止める。"""


def socket_path() -> str:
    """den のソケットの場所。空の環境変数は、付いていないものとする。"""
    explicit = os.environ.get("DEN_SOCKET")
    if explicit:
        return explicit
    state = os.environ.get("DEN_STATE_DIR") or os.path.join(os.path.expanduser("~"), ".local/state/den")
    return os.path.join(state, "den.sock")


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str, timeout: float) -> None:
        super().__init__("den", timeout=timeout)
        self.path = path

    def connect(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.settimeout(self.timeout)
        sock.connect(self.path)
        self.sock = sock


def request(method: str, path: str, body: dict | None, timeout: float) -> dict:
    """den に頼み、レスポンスの JSON を返す。den の `error` は `message` で止める。"""
    sock = socket_path()
    conn = UnixConnection(sock, timeout)
    try:
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode()
        headers = {} if data is None else {"content-type": "application/json"}
        conn.request(method, path, body=data, headers=headers)
        raw = conn.getresponse().read()
    except (TimeoutError, socket.timeout) as error:
        # タイムアウトは OSError の仲間なので、先に受ける
        raise Fail(f"den のレスポンスがタイムアウトしました（{timeout:g} 秒）") from error
    except http.client.HTTPException as error:
        # 接続した後に切れた（RemoteDisconnected は OSError の仲間でもあるので、先に受ける）
        raise Fail(f"den がレスポンスを返す前に切れました: {error}") from error
    except OSError as error:
        raise Fail(f"den に接続できません（{sock}）: {error}") from error
    finally:
        conn.close()
    try:
        answer = json.loads(raw)
    except ValueError as error:
        raise Fail("den のレスポンスが JSON ではありません") from error
    if not isinstance(answer, dict):
        raise Fail("den のレスポンスが JSON のオブジェクトではありません")
    if "error" in answer:
        raise Fail(str(answer.get("message") or answer["error"]))
    return answer


def session() -> str:
    value = os.environ.get("CLAUDE_CODE_SESSION_ID")
    if not value:
        raise Fail("CLAUDE_CODE_SESSION_ID がありません")
    return value


def me(timeout: float) -> tuple[dict, dict]:
    """今のセッションの人格と、den の daemon。人格でなければ止める。"""
    sid = session()
    data = request("GET", "/personas", None, timeout)
    for persona in data.get("personas") or []:
        if isinstance(persona, dict) and persona.get("session_id") == sid:
            return persona, data.get("daemon") or {}
    raise Fail("den の人格ではありません")


def whoami() -> str:
    persona, _ = me(TIMEOUT["whoami"])
    return json.dumps({"id": persona["id"], "session": session()}, ensure_ascii=False)


def oyasumi() -> str:
    answer = request("POST", "/oyasumi", {"session": session()}, TIMEOUT["oyasumi"])
    return json.dumps(answer, ensure_ascii=False)


def nap() -> str:
    data = request("GET", "/personas", None, TIMEOUT["nap"])
    daemon = data.get("daemon") or {}
    return json.dumps({"nap_offer": daemon.get("nap_offer", True), "nap_hours": daemon.get("nap_hours")}, ensure_ascii=False)


def den() -> str:
    persona, daemon = me(TIMEOUT["den"])
    web = daemon.get("web_origin")
    if not web:
        return "この den にはコンソールの URL がありません"
    name = persona.get("display_name") or persona["id"]
    title = f"{name}/{persona['role']} コンソール" if persona.get("role") else f"{name} コンソール"
    return f"{persona.get('emoji') or ''} [{title}]({web}/p/{persona['id']})".lstrip()


STEPS = {"whoami": whoami, "oyasumi": oyasumi, "nap": nap, "den": den}


def main(argv: list[str]) -> int:
    if len(argv) != 2 or argv[1] not in STEPS:
        print(f"使い方: python3 skill.py <{'|'.join(STEPS)}>", file=sys.stderr)
        return 2
    try:
        print(STEPS[argv[1]]())
    except Fail as error:
        print(error, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
