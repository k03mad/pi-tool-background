<p align="center">
  <a href="https://github.com/k03mad/pi-cmd-btw">cmd-btw</a> · <a href="https://github.com/k03mad/pi-cmd-context">cmd-context</a><br>
  <a href="https://github.com/k03mad/pi-prompt-code-audit">prompt-code-audit</a> · <a href="https://github.com/k03mad/pi-prompt-codex-image">prompt-codex-image</a> · <a href="https://github.com/k03mad/pi-prompt-deps-rollout">prompt-deps-rollout</a><br>
  <strong><code>tool-background</code></strong> · <a href="https://github.com/k03mad/pi-tool-recall">tool-recall</a> · <a href="https://github.com/k03mad/pi-tool-reload">tool-reload</a> · <a href="https://github.com/k03mad/pi-tool-todo">tool-todo</a> · <a href="https://github.com/k03mad/pi-tool-web">tool-web</a><br>
  <a href="https://github.com/k03mad/pi-ui-bell">ui-bell</a> · <a href="https://github.com/k03mad/pi-ui-clean-copy">ui-clean-copy</a> · <a href="https://github.com/k03mad/pi-ui-edit">ui-edit</a> · <a href="https://github.com/k03mad/pi-ui-footer">ui-footer</a> · <a href="https://github.com/k03mad/pi-ui-rounded">ui-rounded</a> · <a href="https://github.com/k03mad/pi-ui-shell">ui-shell</a> · <a href="https://github.com/k03mad/pi-ui-sidebar">ui-sidebar</a> · <a href="https://github.com/k03mad/pi-ui-timer">ui-timer</a><br>
  <a href="https://github.com/k03mad/pi-session-name">session-name</a> · <a href="https://github.com/k03mad/pi-session-temp">session-temp</a><br>
  <a href="https://github.com/k03mad/pi-agents-md">agents-md</a> · <a href="https://github.com/k03mad/pi-config-backup">config-backup</a> · <a href="https://github.com/k03mad/pi-openai-fast">openai-fast</a>
</p>

# Pi Tool Background

[Pi](https://pi.dev) keeps working while tests, builds and dev servers run in the background.

![Pi running a production build, integration tests and a dev server with the test log expanded above the editor](./screenshot.svg)

## Install

```bash
pi install npm:@k03mad/pi-tool-background
```

## Features

- Pi decides which commands to run in the background. A regular `bash` command that’s still running after two minutes moves there automatically without restarting.
- A live panel above the editor shows each job’s name, elapsed time and latest output. In fullscreen mode, click a job to scroll through its log.
- Pi gets notified when a job finishes, goes quiet or prints a line it’s waiting for, such as a server’s startup message.
- Jobs keep running through `/reload` and stop when you switch sessions or quit Pi.

## Acknowledgments

Inspired by [@Pringled](https://github.com/Pringled)’s [pi-background](https://github.com/Pringled/pi-extensions/tree/main/packages/pi-background).
