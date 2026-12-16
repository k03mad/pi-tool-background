<p align="center">
  <a href="https://github.com/k03mad/pi-cmd-btw">btw</a>
  <a href="https://github.com/k03mad/pi-cmd-context">context</a>&thinsp;│&thinsp;<strong><code>background</code></strong>
  <a href="https://github.com/k03mad/pi-tool-recall">recall</a>
  <a href="https://github.com/k03mad/pi-tool-todo">todo</a>
  <a href="https://github.com/k03mad/pi-tool-web">web</a>&thinsp;│&thinsp;<a href="https://github.com/k03mad/pi-ui-bell">bell</a>
  <a href="https://github.com/k03mad/pi-ui-clean-copy">copy</a>
  <a href="https://github.com/k03mad/pi-ui-edit">edit</a>
  <a href="https://github.com/k03mad/pi-ui-footer">footer</a>
  <a href="https://github.com/k03mad/pi-ui-timer">timer</a>&thinsp;│&thinsp;<a href="https://github.com/k03mad/pi-session-name">name</a>
  <a href="https://github.com/k03mad/pi-session-temp">temp</a>&thinsp;│&thinsp;<a href="https://github.com/k03mad/pi-openai-fast">fast</a>&thinsp;│&thinsp;<a href="https://github.com/k03mad/pi-config-backup">backup</a>&thinsp;│&thinsp;<a href="https://github.com/k03mad/pi-prompt-code-audit">audit</a>
  <a href="https://github.com/k03mad/pi-prompt-codex-image">image</a>
</p>

# Pi Tool Background

[Pi](https://pi.dev) keeps working while tests, builds and dev servers run in the background.

![Pi running a production build, integration tests and a dev server with the test log expanded above the editor](./screenshot.png)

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
