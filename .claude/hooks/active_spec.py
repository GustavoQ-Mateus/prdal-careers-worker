import re
from pathlib import Path

from _comum import current_branch, project_dir, run

EXPECTED_GITHUB_ACCOUNT = "GustavoQ-Mateus"
PROTECTED_BRANCHES = {"main", "master"}
SPEC_NAME = re.compile(r"spec-v(\d+)\.(\d+)\.(\d+)\.md$")
STATUS_LINE = re.compile(r"status\s*[:|]\s*\**\s*([\w ]+)", re.IGNORECASE)


def spec_version(path: Path) -> tuple[int, int, int]:
    match = SPEC_NAME.search(path.name)
    return tuple(int(part) for part in match.groups()) if match else (0, 0, 0)


def spec_status(path: Path) -> str:
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines()[:30]:
        match = STATUS_LINE.search(line)
        if match:
            return match.group(1).strip()
    return "sem status"


def describe(repository: Path) -> list[str]:
    branch = current_branch(repository) or "sem branch"
    lines = [f"{repository.name}: branch {branch}"]
    if branch in PROTECTED_BRANCHES:
        lines.append("  Atenção, você está na main. Crie a branch da spec antes de editar.")
    specs = sorted((repository / "docs" / "specs").glob("spec-v*.md"), key=spec_version)
    if not specs:
        lines.append("  Nenhuma spec em docs/specs.")
        return lines
    latest = specs[-1]
    lines.append(f"  Última spec: {latest.name}, status {spec_status(latest)}")
    approved = [spec.name for spec in specs if spec_status(spec).lower().startswith("aprovada")]
    if approved and approved[-1] != latest.name:
        lines.append(f"  Spec aprovada em andamento: {approved[-1]}")
    return lines


def github_account_warning(root: Path) -> str:
    code, login = run(["gh", "api", "user", "--jq", ".login"], root, timeout=8)
    if code != 0 or login.strip() == EXPECTED_GITHUB_ACCOUNT:
        return ""
    return f"Conta ativa do gh é {login.strip()}. Troque com: gh auth switch --hostname github.com --user {EXPECTED_GITHUB_ACCOUNT}"


def main() -> None:
    root = project_dir()
    repositories = [root] if (root / ".git").exists() else sorted(c for c in root.iterdir() if (c / ".git").exists())
    output = []
    for repository in repositories:
        output.extend(describe(repository))
    warning = github_account_warning(root)
    if warning:
        output.append(warning)
    if output:
        print("Estado do projeto no início da sessão:\n" + "\n".join(output))


if __name__ == "__main__":
    main()
