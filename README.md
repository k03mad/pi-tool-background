[cmd-btw](https://github.com/k03mad/pi-cmd-btw/blob/master/README.md) · [cmd-context](https://github.com/k03mad/pi-cmd-context/blob/master/README.md)\
[prompt-code-audit](https://github.com/k03mad/pi-prompt-code-audit/blob/master/README.md) · [prompt-codex-image](https://github.com/k03mad/pi-prompt-codex-image/blob/master/README.md) · [prompt-deps-rollout](https://github.com/k03mad/pi-prompt-deps-rollout/blob/master/README.md)\
**`tool-background`** · [tool-reload](https://github.com/k03mad/pi-tool-reload/blob/master/README.md) · [tool-subagent](https://github.com/k03mad/pi-tool-subagent/blob/master/README.md) · [tool-todo](https://github.com/k03mad/pi-tool-todo/blob/master/README.md) · [tool-web](https://github.com/k03mad/pi-tool-web/blob/master/README.md)\
[ui-bell](https://github.com/k03mad/pi-ui-bell/blob/master/README.md) · [ui-clean-copy](https://github.com/k03mad/pi-ui-clean-copy/blob/master/README.md) · [ui-edit](https://github.com/k03mad/pi-ui-edit/blob/master/README.md) · [ui-editor](https://github.com/k03mad/pi-ui-editor/blob/master/README.md) · [ui-footer](https://github.com/k03mad/pi-ui-footer/blob/master/README.md) · [ui-rounded](https://github.com/k03mad/pi-ui-rounded/blob/master/README.md) · [ui-shell](https://github.com/k03mad/pi-ui-shell/blob/master/README.md) · [ui-sidebar](https://github.com/k03mad/pi-ui-sidebar/blob/master/README.md)\
[session-memory](https://github.com/k03mad/pi-session-memory/blob/master/README.md) · [session-name](https://github.com/k03mad/pi-session-name/blob/master/README.md) · [session-temp](https://github.com/k03mad/pi-session-temp/blob/master/README.md)\
[agents-md](https://github.com/k03mad/pi-agents-md/blob/master/README.md) · [config-backup](https://github.com/k03mad/pi-config-backup/blob/master/README.md) · [openai-fast](https://github.com/k03mad/pi-openai-fast/blob/master/README.md)

# [Pi Tool Background](https://pi.dev/packages/@k03mad/pi-tool-background)

[Pi](https://pi.dev) keeps working while tests, builds and dev servers run in the background.

![Pi running a production build, integration tests and a dev server with the test log expanded above the editor](https://raw.githubusercontent.com/k03mad/pi-tool-background/master/screenshot.svg)

## Install

```bash
pi install npm:@k03mad/pi-tool-background
```

## Features

- Pi uses `bg_run` for polling, waiting and commands expected to run for more than 30 seconds or indefinitely.
- A live panel above the editor shows each job’s name, elapsed time and latest output. In fullscreen mode, click a job to scroll through its log.
- Queue a job with `depends_on: ["#1", "#2"]` to wait for both jobs to succeed. Use `on_failure: "run"` to run after errors too, but never after a stop or skip. Persistent jobs can’t be dependencies.
- Click `[stop]` in an expanded job to cancel it and skip dependent jobs. This stops its child processes, wakes Pi and tells it not to restart the job unless you ask.
- Pi gets notified when a job finishes, goes quiet or prints a line it’s waiting for, such as a server’s startup message.
- Jobs keep running through `/reload` and stop when you switch sessions or quit Pi.

## Move a running command to the background

To enable Ctrl+B in the TUI, create `~/.pi/agent/pi-tool-background.json` (or use your custom Pi agent directory):

```json
{
  "backgroundShortcutEnabled": true,
  "backgroundShortcut": "ctrl+b"
}
```

Start Pi normally or run `/reload`. The shortcut is off unless `backgroundShortcutEnabled` is `true`. Set it to `false` to disable the shortcut without losing your key choice.

`backgroundShortcut` defaults to `"ctrl+b"` (normally cursor-left). Choose another Ctrl+letter binding such as `"ctrl+j"` if needed.

Press it while Pi runs a single built-in `bash` tool call. The same process keeps its timeout. Pi receives a job ID and a log starting at the shortcut; use `bg_status` or `bg_kill` as usual. This doesn’t apply to `!` commands, nested tool calls or third-party Bash backends.

## Acknowledgments

Inspired by [@Pringled](https://github.com/Pringled)’s [pi-background](https://github.com/Pringled/pi-extensions/tree/main/packages/pi-background).
