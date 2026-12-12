# pi-t3

Import the current [Pi](https://pi.dev) session into [T3 Code](https://t3.codes) and continue it there.

## Install

Requires Pi 1.9 or later, Node.js 22.19 or later, and a running T3 Code with the `t3` CLI and the Pi provider enabled.

```sh
pi install npm:@thgilciffart/pi-t3
```

Run `/reload` in an open Pi session.

## Import a session

```text
/t3
/t3 --open
/t3 --no-open
```

`/t3` waits for the current turn to finish, imports the session, and asks what to do next:

- **Open in T3 Code and quit Pi** opens the thread in the desktop app and exits Pi.
- **Open in T3 Code** opens the thread and keeps Pi running.
- **Done** keeps Pi running and ends with an **Open in T3 Code** link. Click it to open the thread in the desktop app; no Shift needed.

`--open` and `--no-open` skip the question.

The T3 thread shows the conversation's text and continues the same Pi session file, so the agent keeps its full context, including tool calls. Continue in one place at a time: Pi and T3 Code both append to that file.

Pi's built-in `/import` loads a JSONL file into Pi, so this extension uses `/t3`.

## How it works

The extension uses T3 Code's built-in session importer, the same one behind T3's import screen:

1. It finds the T3 project T3 Code files this session under. T3 groups sessions by repository, so a project at a parent folder, such as your home directory, does not cover a nested repository. If the repository has no project, `/t3` offers to add one.
2. It imports the project's recent sessions and opens the thread for this one.

T3's importer works per project. If the project has other unimported Claude Code, Codex, or Pi sessions from the last 30 days, T3 imports them too, and `/t3` reports how many. T3 files imported threads as settled; `/t3` moves the current session's thread back to the inbox and leaves the others settled. Running `/t3` again is safe: T3 skips sessions it already imported and opens the existing thread.

For each run, the extension gets a 5-minute T3 access token with `t3 auth session issue` and revokes it at the end. The token covers only orchestration and file access.

## Limits

- Pi saves a session after the first reply. `/t3` cannot import an unsaved or `--no-session` session.
- T3 Code does not import sessions started in your home folder, a temp folder, or `~/Downloads`, even when one of them is a T3 project. Start Pi in a project folder to use `/t3`.
- T3 Code reads Pi sessions from `~/.pi/agent/sessions`, or from `PI_CODING_AGENT_SESSION_DIR` or `PI_CODING_AGENT_DIR` when set in T3's Pi provider settings. Sessions stored elsewhere, for example with `--session-dir`, are not found.
- T3 imports the active branch's user and assistant text. Earlier messages may be trimmed in very long sessions. The session file itself stays complete.
- The extension talks to T3 Code's internal WebSocket API, tested against T3 Code nightly 0.1.16 (December 2026). A T3 update may change it.

## Settings

| Variable | Effect |
| --- | --- |
| `PI_T3_BIN` | Path to the `t3` CLI. Default: `t3` on `PATH`. |
| `T3CODE_HOME` | T3 Code data directory. Default: `~/.t3`. |

## Develop

Requires [Bun](https://bun.sh) 1.4 or later.

```sh
bun install
bun run check
bun test
pi -e ./src/index.ts
```

Releases are automated. See [publishing](docs/publishing.md).

[MIT license](LICENSE).
