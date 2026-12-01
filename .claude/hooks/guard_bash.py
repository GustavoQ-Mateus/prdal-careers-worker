import re
import shlex
from pathlib import Path

from _comum import block, current_branch, git, is_sensitive, project_dir, read_event

PROTECTED_BRANCHES = {"main", "master"}
AI_TRAILERS = re.compile(r"co-authored-by|generated with|noreply@anthropic\.com|🤖", re.IGNORECASE)
SEGMENT_SEPARATOR = re.compile(r"&&|\|\||;|\|")
READ_COMMANDS = {"cat", "type", "less", "more", "head", "tail", "bat", "get-content", "gc", "strings"}
FORCE_FLAGS = {"--force", "-f", "--force-with-lease", "--force-if-includes"}
BYPASS_FLAGS = {"--no-verify", "-n"}
ADD_ALL_ARGS = {".", "-A", "--all", "-u", "--update", ":/"}


def tokenize(segment: str) -> list[str]:
    try:
        return shlex.split(segment, posix=True)
    except ValueError:
        return segment.split()


def git_subcommand(tokens: list[str]) -> tuple[str, list[str], Path | None]:
    index = 1
    directory = None
    while index < len(tokens) and tokens[index].startswith("-"):
        if tokens[index] == "-C" and index + 1 < len(tokens):
            directory = Path(tokens[index + 1])
            index += 2
            continue
        index += 2 if tokens[index] == "-c" else 1
    if index >= len(tokens):
        return "", [], directory
    return tokens[index], tokens[index + 1 :], directory


def resolve(base: Path, directory: Path | None) -> Path:
    if directory is None:
        return base
    return directory if directory.is_absolute() else base / directory


def check_commit(arguments: list[str], cwd: Path) -> None:
    if BYPASS_FLAGS & set(arguments):
        block("Commit com --no-verify está bloqueado. Corrija o que o hook de pre-commit apontou.")
    branch = current_branch(cwd)
    if branch in PROTECTED_BRANCHES:
        block(f"Commit direto na {branch} está bloqueado. Crie a branch da spec com: git switch -c feature/<nome-curto>")


def check_push(arguments: list[str], cwd: Path) -> None:
    if FORCE_FLAGS & set(arguments) or any(argument.startswith("+") for argument in arguments):
        block("Force push está bloqueado.")
    refspecs = [argument for argument in arguments if not argument.startswith("-")][1:]
    for refspec in refspecs:
        target = refspec.split(":")[-1].removeprefix("refs/heads/")
        if target in PROTECTED_BRANCHES:
            block(f"Push direto na {target} está bloqueado. Abra um PR a partir da branch da spec.")
    if not refspecs and current_branch(cwd) in PROTECTED_BRANCHES:
        block("Push direto na main está bloqueado. Abra um PR a partir da branch da spec.")


def check_add(arguments: list[str], cwd: Path) -> None:
    explicit = [argument for argument in arguments if not argument.startswith("-") or argument in ADD_ALL_ARGS]
    sensitive = [argument for argument in explicit if is_sensitive(argument)]
    if ADD_ALL_ARGS & set(arguments):
        pending = git(["ls-files", "--others", "--modified", "--exclude-standard"], cwd).splitlines()
        sensitive += [path for path in pending if is_sensitive(path)]
    if sensitive:
        block(f"git add de arquivo sensível está bloqueado: {', '.join(sorted(set(sensitive)))}. Coloque no .gitignore.")


def check_segment(tokens: list[str], cwd: Path) -> None:
    command = tokens[0].lower()
    if command in READ_COMMANDS and any(is_sensitive(argument) for argument in tokens[1:]):
        block("Leitura de segredo pelo terminal está bloqueada. Use o .env.example como referência.")
    if command != "git":
        return
    subcommand, arguments, directory = git_subcommand(tokens)
    target = resolve(cwd, directory)
    if subcommand == "commit":
        check_commit(arguments, target)
    elif subcommand == "push":
        check_push(arguments, target)
    elif subcommand == "add":
        check_add(arguments, target)


def main() -> None:
    event = read_event()
    command = (event.get("tool_input") or {}).get("command", "")
    if not command:
        return
    if re.search(r"\bgit\b.*\bcommit\b", command) and AI_TRAILERS.search(command):
        block("Commit com Co-Authored-By, Generated with ou referência à IA está bloqueado. Tire a linha da mensagem.")
    cwd = Path(event.get("cwd") or project_dir())
    for segment in SEGMENT_SEPARATOR.split(command):
        tokens = tokenize(segment.strip())
        if not tokens:
            continue
        if tokens[0] == "cd" and len(tokens) > 1:
            cwd = resolve(cwd, Path(tokens[1]))
            continue
        check_segment(tokens, cwd)


if __name__ == "__main__":
    main()
