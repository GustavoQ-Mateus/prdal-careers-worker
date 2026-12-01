import json
import os
import tempfile
from pathlib import Path

from _comum import block, git, project_dir, read_event, run

MAX_BLOCKS_PER_SESSION = 3
CHECK_TIMEOUT_SECONDS = 300
OUTPUT_TAIL_LINES = 40
UNIT_TEST_FILTER_DOTNET = "Category!=Integration&Category!=E2E"
UNIT_TEST_MARKERS_PYTHON = "not integration and not e2e"
PYTEST_NO_TESTS_COLLECTED = 5
TOOL_MISSING_CODE = 127
TOOL_MISSING_MARKERS = ("No module named", "não encontrado no PATH", "Failed to spawn")


def repositories(root: Path) -> list[Path]:
    if (root / ".git").exists():
        return [root]
    return sorted(child for child in root.iterdir() if (child / ".git").exists())


def changed_files(repository: Path) -> list[Path]:
    output = git(["status", "--porcelain", "--untracked-files=all"], repository)
    files = []
    for line in output.splitlines():
        path = line[3:].split(" -> ")[-1].strip('"')
        file = repository / path
        if file.exists():
            files.append(file)
    return files


def project_root(file: Path, repository: Path) -> tuple[str, Path] | None:
    for directory in [file.parent, *file.parent.parents]:
        if list(directory.glob("*.sln")) or list(directory.glob("*.slnx")):
            return "dotnet", directory
        if (directory / "pyproject.toml").exists():
            return "python", directory
        if (directory / "package.json").exists() and "node_modules" not in directory.parts:
            return "node", directory
        if (directory / "go.mod").exists():
            return "go", directory
        if directory == repository:
            break
    if file.suffix == ".cs":
        projects = list(file.parent.glob("*.csproj"))
        return ("dotnet", file.parent) if projects else None
    return None


def python_checks(directory: Path) -> list[list[str]]:
    prefix = ["uv", "run", "--frozen"] if (directory / "uv.lock").exists() else ["python", "-m"]
    return [
        [*prefix, "ruff", "check", "."],
        [*prefix, "pytest", "-q", "-x", "-m", UNIT_TEST_MARKERS_PYTHON],
    ]


def node_checks(directory: Path) -> list[list[str]]:
    scripts = json.loads((directory / "package.json").read_text(encoding="utf-8")).get("scripts", {})
    npm = "npm.cmd" if os.name == "nt" else "npm"
    checks = [[npm, "run", "--silent", "lint"]] if "lint" in scripts else []
    test_script = "test:unit" if "test:unit" in scripts else "test" if "test" in scripts else None
    if test_script:
        checks.append([npm, "run", "--silent", test_script])
    return checks


def checks_for(kind: str, directory: Path) -> list[list[str]]:
    if kind == "python":
        return python_checks(directory)
    if kind == "dotnet":
        return [
            ["dotnet", "build", "-nologo", "-v", "q"],
            ["dotnet", "test", "--no-build", "-nologo", "--filter", UNIT_TEST_FILTER_DOTNET],
        ]
    if kind == "node":
        return node_checks(directory)
    if kind == "go":
        return [["go", "vet", "./..."], ["go", "test", "-short", "./..."]]
    return []


def is_failure(command: list[str], code: int, output: str) -> bool:
    if code == TOOL_MISSING_CODE or any(marker in output for marker in TOOL_MISSING_MARKERS):
        return False
    if "pytest" in command and code == PYTEST_NO_TESTS_COLLECTED:
        return False
    return code != 0


def counter_file(session_id: str) -> Path:
    return Path(tempfile.gettempdir()) / f"claude-quick-check-{session_id or 'default'}.txt"


def register_block(session_id: str) -> int:
    file = counter_file(session_id)
    count = int(file.read_text()) + 1 if file.exists() else 1
    file.write_text(str(count))
    return count


def reset_blocks(session_id: str) -> None:
    counter_file(session_id).unlink(missing_ok=True)


def main() -> None:
    if os.environ.get("QUICK_CHECK") == "0":
        return
    event = read_event()
    session_id = event.get("session_id", "")
    targets: dict[Path, str] = {}
    for repository in repositories(project_dir()):
        for file in changed_files(repository):
            found = project_root(file, repository)
            if found:
                targets[found[1]] = found[0]
    os.environ["CI"] = "true"
    failures = []
    for directory, kind in targets.items():
        for command in checks_for(kind, directory):
            code, output = run(command, directory, timeout=CHECK_TIMEOUT_SECONDS)
            if is_failure(command, code, output):
                tail = "\n".join(output.splitlines()[-OUTPUT_TAIL_LINES:])
                failures.append(f"[{directory}] {' '.join(command)} saiu com {code}\n{tail}")
                break
    if not failures:
        reset_blocks(session_id)
        return
    if register_block(session_id) > MAX_BLOCKS_PER_SESSION:
        reset_blocks(session_id)
        return
    block("A verificação rápida falhou. Corrija antes de encerrar:\n\n" + "\n\n".join(failures))


if __name__ == "__main__":
    main()
