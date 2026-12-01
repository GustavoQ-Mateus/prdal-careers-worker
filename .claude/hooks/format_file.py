import os
import shutil
from pathlib import Path

from _comum import project_dir, read_event, run

PRETTIER_EXTENSIONS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".css", ".scss", ".html", ".json", ".yaml", ".yml"}
FORMAT_TIMEOUT_SECONDS = 60


def find_upwards(start: Path, relative: str, stop: Path) -> Path | None:
    for directory in [start, *start.parents]:
        candidate = directory / relative
        if candidate.exists():
            return candidate
        if directory == stop:
            break
    return None


def prettier_command(file: Path, root: Path) -> list[str] | None:
    name = "prettier.cmd" if os.name == "nt" else "prettier"
    binary = find_upwards(file.parent, f"node_modules/.bin/{name}", root)
    return [str(binary), "--write", str(file)] if binary else None


def python_commands(file: Path) -> list[list[str]]:
    if shutil.which("ruff"):
        return [["ruff", "format", str(file)], ["ruff", "check", "--select", "I", "--fix", str(file)]]
    if shutil.which("uv"):
        return [["uv", "run", "--no-sync", "ruff", "format", str(file)]]
    return []


def commands_for(file: Path, root: Path) -> list[list[str]]:
    extension = file.suffix.lower()
    if extension == ".py":
        return python_commands(file)
    if extension == ".cs":
        relative = file.relative_to(root).as_posix() if file.is_relative_to(root) else str(file)
        return [["dotnet", "format", "whitespace", str(root), "--folder", "--include", relative]]
    if extension == ".go":
        return [["gofmt", "-w", str(file)]]
    if extension in {".kt", ".kts"}:
        return [["ktlint", "-F", str(file)]]
    if extension == ".tf":
        return [["terraform", "fmt", str(file)]]
    if extension in PRETTIER_EXTENSIONS:
        command = prettier_command(file, root)
        return [command] if command else []
    return []


def main() -> None:
    tool_input = read_event().get("tool_input") or {}
    path = tool_input.get("file_path")
    if not path:
        return
    file = Path(path)
    if not file.exists() or "node_modules" in file.parts:
        return
    root = project_dir()
    for command in commands_for(file, root):
        run(command, root, timeout=FORMAT_TIMEOUT_SECONDS)


if __name__ == "__main__":
    main()
