[pi-cmd-btw](https://github.com/k03mad/pi-cmd-btw) · [pi-cmd-context](https://github.com/k03mad/pi-cmd-context) · [pi-session-name](https://github.com/k03mad/pi-session-name) · **`pi-tool-background`** · [pi-tool-recall](https://github.com/k03mad/pi-tool-recall) · [pi-tool-todo](https://github.com/k03mad/pi-tool-todo) · [pi-ui-bell](https://github.com/k03mad/pi-ui-bell) · [pi-ui-edit](https://github.com/k03mad/pi-ui-edit) · [pi-ui-timer](https://github.com/k03mad/pi-ui-timer)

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
