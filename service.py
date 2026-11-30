"""Run the local note review app as a macOS user LaunchAgent."""
import argparse
import json
import os
import plistlib
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from contextlib import closing
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
INSTALL = Path.home() / "Library" / "Application Support" / "LocalNoteReview"
APP = INSTALL / "app"
RUNTIME = INSTALL / "data"
CONFIG = RUNTIME / "settings.json"
PLIST = RUNTIME / "local.note-review.web.plist"
LOG = RUNTIME / "service.log"
HISTORY = RUNTIME / "insight-history.sqlite3"
APP_FILES = (
    "index.html", "style.css", "app.js", "taxonomy.js", "markdown.js",
    "server.py", "insight_prompts.py", "insight_history.py", "service.py",
    "vendor/marked.js", "vendor/marked-LICENSE.md",
)
LABEL = "local.note-review.web"
CREDENTIALS = ("GETNOTE_API_KEY", "GETNOTE_CLIENT_ID")
DOMAIN = f"gui/{os.getuid()}"
TARGET = DOMAIN + "/" + LABEL


def private_write(target, value):
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix=".pending-", delete=False) as temporary:
        temporary.write(value)
    os.replace(temporary.name, target)


def settings():
    if not CONFIG.exists():
        return {}
    if stat.S_IMODE(CONFIG.stat().st_mode) & 0o077:
        raise ValueError("运行配置权限过宽。请将 settings.json 的权限设为 600。")
    return json.loads(CONFIG.read_text(encoding="utf-8"))


def deploy():
    INSTALL.mkdir(mode=0o700, parents=True, exist_ok=True)
    for name in APP_FILES:
        target = APP / name
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        private_write(target, (ROOT / name).read_bytes())


def migrate_history():
    source = ROOT / ".data" / "insight-history.sqlite3"
    if HISTORY.exists() or not source.is_file():
        return
    with tempfile.NamedTemporaryFile(dir=RUNTIME, prefix=".history-", delete=False) as temporary:
        snapshot = Path(temporary.name)
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as original, closing(sqlite3.connect(snapshot)) as copied:
        original.backup(copied)
        if copied.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise ValueError("洞察历史快照校验失败，请检查本机数据库。")
    os.replace(snapshot, HISTORY)


def prepare():
    INSTALL.mkdir(mode=0o700, parents=True, exist_ok=True)
    RUNTIME.mkdir(mode=0o700, parents=True, exist_ok=True)
    old = settings()
    cached = old.get("credentials", {})
    values = {key: os.environ.get(key) or cached.get(key) for key in CREDENTIALS}
    if not all(values.values()):
        raise ValueError("缺少得到大脑授权。请在已有 GETNOTE_API_KEY 和 GETNOTE_CLIENT_ID 的环境运行 prepare。")
    port = int(os.environ.get("NOTE_REVIEW_PORT", old.get("port", 8767)))
    if not 1024 <= port <= 65535:
        raise ValueError("端口须在 1024–65535 之间。")
    bundle = Path("/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex")
    codex = os.environ.get("NOTE_REVIEW_CODEX") or shutil.which("codex") or old.get("codex")
    if not codex and bundle.is_file():
        codex = str(bundle)
    config = {
        "credentials": values,
        "port": port,
        "codex": codex,
        "codex_home": os.environ.get("CODEX_HOME") or old.get("codex_home"),
        "history_path": os.environ.get("NOTE_REVIEW_HISTORY_PATH") or old.get("history_path") or str(HISTORY),
    }
    deploy()
    migrate_history()
    private_write(CONFIG, json.dumps(config, ensure_ascii=False).encode("utf-8"))
    plist = {
        "Label": LABEL,
        "ProgramArguments": [sys.executable, "-u", "-B", str(APP / "service.py"), "run"],
        "WorkingDirectory": str(APP),
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 15,
        "StandardOutPath": str(LOG),
        "StandardErrorPath": str(LOG),
    }
    private_write(PLIST, plistlib.dumps(plist))
    return config


def service_environment(config):
    if not config:
        raise ValueError("服务尚未配置。请先运行 python3 service.py prepare。")
    env = dict(os.environ)
    env.update(config["credentials"])
    env["NOTE_REVIEW_PORT"] = str(config["port"])
    for field, name in (("codex", "NOTE_REVIEW_CODEX"), ("codex_home", "CODEX_HOME"),
                        ("history_path", "NOTE_REVIEW_HISTORY_PATH")):
        if config.get(field):
            env[name] = config[field]
    return env


def launchctl(*args):
    return subprocess.run(["/bin/launchctl", *args], capture_output=True, text=True)


def current_job():
    result = launchctl("print", TARGET)
    return result.stdout if result.returncode == 0 else ""


def require_success(result, action):
    if result.returncode:
        message = result.stderr.strip() or f"退出码 {result.returncode}"
        raise ValueError(f"{action}失败。{message}")


def show_status():
    job = current_job()
    if not job:
        print(f"{TARGET} · 未加载")
    else:
        for field in ("state", "pid", "last exit code"):
            match = re.search(r"^\s*" + field + r"\s*=\s*(.+)$", job, re.MULTILINE)
            if match:
                print(f"{field}: {match.group(1).strip()}")
    port = settings().get("port", 8767)
    try:
        with urlopen(f"http://127.0.0.1:{port}/api/status", timeout=3) as result:
            status = json.load(result)
        print(f"网页 http://127.0.0.1:{port}/ · {status['phase']} · {status['count']} 条笔记")
        if status.get("error"):
            print(status["error"])
    except OSError:
        print(f"网页暂未响应。日志 {LOG}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "deploy", "start", "restart", "status", "stop", "run", "check-model"))
    args = parser.parse_args()
    action = args.action
    if action == "run":
        env = service_environment(settings())
        os.execve(sys.executable, [sys.executable, "-u", "-B", str(ROOT / "server.py")], env)
    elif action == "prepare":
        config = prepare()
        print(f"运行配置已准备，端口 {config['port']}。LaunchAgent 描述文件 {PLIST}")
    elif action == "deploy":
        deploy()
        print(f"运行副本已更新。{APP}")
    elif action == "start":
        if current_job():
            print(f"{TARGET} 已加载。")
        else:
            prepare()
            require_success(launchctl("bootstrap", DOMAIN, str(PLIST)), "加载后台服务")
            print(f"{TARGET} 已加载。")
    elif action == "restart":
        if not current_job():
            raise ValueError("服务尚未加载。请先运行 python3 service.py start。")
        prepare()
        require_success(launchctl("kickstart", "-k", TARGET), "重启后台服务")
        print(f"{TARGET} 已重启。")
    elif action == "stop":
        if current_job():
            require_success(launchctl("bootout", TARGET), "停止后台服务")
        print(f"{TARGET} 已停止。")
    elif action == "status":
        show_status()
    elif action == "check-model":
        config = settings()
        executable = config.get("codex") or shutil.which("codex")
        if not executable:
            raise ValueError("未配置 Codex CLI。同步、浏览和回顾可继续使用。")
        env = service_environment(config)
        for key in CREDENTIALS:
            env.pop(key, None)
        result = subprocess.run([executable, "login", "status"], env=env, capture_output=True, text=True, timeout=20)
        if result.returncode:
            raise ValueError("Codex CLI 未登录或登录状态暂不可查。")
        print("Codex CLI 登录状态可用。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
