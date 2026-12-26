# Changelog

## [0.4.7]

### Changed

- Updated development dependencies.

## [0.4.6]

### Fixed

- Individual and grouped `bg_run` results no longer report jobs as started when the launch status is missing or invalid.

## [0.4.5]

### Fixed

- `bg_run` once again tells the agent to continue independent work or end its turn instead of waiting for a job to finish within a response.

## [0.4.4]

### Changed

- Notifications and compact tool results now use the same `BG:1` job IDs and `·` separators as the widget.
- Completion notifications show the status and duration in the header. Failed jobs show the exit code there instead of repeating it below the log.

## [0.4.3]

### Fixed

- The ellipsis on truncated widget lines now matches the color of the preceding text.

## [0.4.2]

### Changed

- The widget now shows job IDs as `BG:1` instead of `#1`, including in dependency lists. Background tools accept both formats.

## [0.4.1]

### Changed

- Jobs and job groups now use larger expand and collapse arrows (`▶` and `▼`).

### Fixed

- Collapsed job previews now trim leading and trailing whitespace without changing indentation in expanded logs.

## [0.4.0]

### Added

- `bg_run` can queue a command with `depends_on` until other jobs succeed. Use `on_failure: "run"` to run after errors too. Stopped or skipped jobs always block their dependents.
- The live panel and `bg_status` show which jobs are waiting and why. Queued jobs survive `/reload` and can be cancelled with `[stop]` or `bg_kill`.

### Changed

- The widget’s `[Stop]` button is now `[stop]`.
- Pi now gets a reminder to leave output unredirected for automatic logging, live output and silence alerts.

## [0.3.0]

### Added

- In fullscreen mode, expand a job and click `[Stop]` to stop it and its child processes. Pi wakes up, sees `stopped by user`, and is told not to restart the job unless you ask.

## [0.2.4]

### Fixed

- Resuming a session no longer reuses background job numbers from other branches of the same session.

## [0.2.3]

### Changed

- Added Thomas van Dongen’s copyright notice for `pi-background` to the MIT license.

## [0.2.2]

### Changed

- Shortened the README description of background jobs and reduced the screenshot size.

## [0.2.1]

### Changed

- Updated the README menu, package link and screenshot so they work on GitHub, npm and pi.dev.

## [0.2.0]

### Changed

- **Breaking:** Regular `bash` commands stay in the foreground instead of moving to the background after two minutes. Use `bg_run` for long commands, polling and waiting.
- Job names and notifications now use compact previews of long or multiline commands. `bg_status` still shows the full command.

## [0.1.9]

### Changed

- Pi’s default system prompt now lists `bg_run`, `bg_status`, and `bg_kill` alongside the built-in tools.

## [0.1.8]

### Changed

- Updated development dependencies.

## [0.1.7]

### Changed

- Shortened the background tool descriptions and kept one rule about when to use `bg_run` and how to wait for results.

## [0.1.6]

### Changed

- The README menu now links to npm packages on npm and repositories on GitHub.

## [0.1.5]

### Changed

- The README and Pi package gallery now share the same SVG screenshot.

## [0.1.4]

### Fixed

- Shortening long job names in grouped cards now preserves the background color.

## [0.1.3]

### Changed

- Commands now keep the same process state when moving to the background.
- Simplified notification grouping, log scrolling and line break handling.

## [0.1.2]

### Changed

- Updated development dependencies and added explicit return types to the job widget and renderers.

## [0.1.1]

### Fixed

- The widget now shortens long job names to fit the terminal, leaving room for elapsed time and the latest log line.
- Completion cards now wrap long job names instead of cutting them off after 60 characters.

## [0.1.0]

- Initial release.
