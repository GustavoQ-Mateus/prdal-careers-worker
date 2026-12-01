import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

SENSITIVE_ALLOWED_NAMES = {".env.example", ".env.sample", ".env.template"}
SENSITIVE_EXTENSIONS = {".pem", ".key", ".pfx", ".p12", ".jks", ".keystore"}
SENSITIVE_PREFIXES = ("id_rsa", "id_ed25519", "id_ecdsa")


sys.stdout.reconfigure(encoding="utf-8")
sys.stderr.reconfigure(encoding="utf-8")


def read_event() -> dict:
    try:
        return json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError, ValueError):
        return {}


def block(message: str) -> None:
    print(message, file=sys.stderr)
    sys.exit(2)


def project_dir() -> Path:
    return Path(os.environ.get("CLAUDE_PROJECT_DIR") or os.getcwd())


def is_sensitive(path: str) -> bool:
    name = Path(path.strip("\"'")).name.lower()
    if not name or name in SENSITIVE_ALLOWED_NAMES:
        return False
    if name == ".env" or name.startswith(".env."):
        return True
    if name.startswith(SENSITIVE_PREFIXES) and not name.endswith(".pub"):
        return True
    return Path(name).suffix in SENSITIVE_EXTENSIONS


def run(command: list[str], cwd: Path, timeout: int = 300) -> tuple[int, str]:
    if not cwd.is_dir():
        cwd = project_dir()
    executable = shutil.which(command[0])
    if executable is None:
        return 127, f"{command[0]} não encontrado no PATH"
    try:
        result = subprocess.run(
            [executable, *command[1:]],
            cwd=cwd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return 124, f"tempo esgotado depois de {timeout}s: {' '.join(command)}"
    return result.returncode, (result.stdout + result.stderr).strip()


def git(args: list[str], cwd: Path | None = None) -> str:
    code, output = run(["git", *args], cwd or project_dir(), timeout=30)
    return output if code == 0 else ""


def current_branch(cwd: Path | None = None) -> str:
    return git(["branch", "--show-current"], cwd).strip()
