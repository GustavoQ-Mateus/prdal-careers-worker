from _comum import block, is_sensitive, read_event

FORBIDDEN_CHARACTERS = {chr(0x2014): "travessão"}


def written_text(tool_input: dict) -> str:
    if "content" in tool_input:
        return tool_input.get("content") or ""
    if "new_string" in tool_input:
        return tool_input.get("new_string") or ""
    edits = tool_input.get("edits") or []
    return "\n".join(edit.get("new_string") or "" for edit in edits)


def first_line_with(text: str, character: str) -> int:
    for number, line in enumerate(text.splitlines(), start=1):
        if character in line:
            return number
    return 0


def main() -> None:
    tool_input = read_event().get("tool_input") or {}
    path = tool_input.get("file_path") or tool_input.get("notebook_path") or ""
    if path and is_sensitive(path):
        block(f"Escrita em arquivo sensível está bloqueada: {path}. Use o .env.example.")
    text = written_text(tool_input)
    for character, name in FORBIDDEN_CHARACTERS.items():
        if character in text:
            line = first_line_with(text, character)
            block(f"O conteúdo tem {name}, que o projeto proíbe. Primeira ocorrência na linha {line} do trecho. Reescreva sem ele.")


if __name__ == "__main__":
    main()
