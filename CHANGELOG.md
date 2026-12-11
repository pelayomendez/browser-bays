# Changelog

Releases are tagged `browser-bays--v<version>` (`claude plugin tag --push`).

## Unreleased

- Bays are taken on demand: a new session holds none until an agent calls the new `bay_claim` tool (`claimOn: "start"` in `config.json` restores taking one at session start). The model is told it has no bay and how to get one.
- A session gives its bay back after `releaseMinutes` (30 by default) without a browser call, so sessions left open no longer hold every bay.
- `/bays`, the pane and `bay_info` show when each holder last called its browser (`run/<bay>.used`).
- Eight bays instead of four: violet, pink, cyan and brown join red, blue, green and amber. Only the bays your `config.json` lists are handed out, so an existing config keeps its four until you add the new ones.
- Browser support section in the README and on the site: Chrome, ego lite agent spaces, Firefox, or your own MCP server.
- The launchers moved from `bin/` to `server/`: the strict plugin check now refuses files in `bin/`.
- `ego-lite` driver: the bay is an ego lite agent space named after it (`/bay driver ego-lite`), so ego shows the agent's cursor, click labels and hand-off. Its tools come from a small MCP server over the `ego-browser` CLI. Every ego bay shares the one ego lite that runs ego's agent service, which is never closed when idle. A `config.json` carrying the earlier chrome-devtools form of the driver uses this one instead.
- A driver can name a path it `requires`; a bay whose browser is not installed fails at once with a message naming it.
- `/bays` prints the bays as text as well as opening the pane, so it answers where no pane can show (`claude -p`).
- `/bay allow` and an **Allow** button per bay in `/bays`: shows the allow rule auto mode needs for agents to click and type in a bay, for you to add with `/permissions`. The plugin never writes settings.
- User settings are read through `$.settings.read`, not the file: under an organization policy that refuses plugin access to settings files, `/bays`, `/bay`, `bay_info` and `bay_describe` went unanswered.
- Every bay command, tool and button answers with what failed instead of going silent ("no hook answered") when something fails.
- README: Permissions under auto mode.
- `/bay free <name>` and a **Free** button per held bay in `/bays`: show who holds the bay and what for, then stop its browser server (only while the recorded PID is still that bay's server) and clear its claim and description, so another session can take it. Your own bay needs `--own`.
- A bay whose server died mid-session no longer leaves the session stuck: `/bay`, `/bay <its name>`, `/bay focus`, `bay_info`, a failed browser call and a check every minute notice it and reconnect it ("Bay red's server had stopped; restarted it."). If that fails, the band, `/bays` and the pane show the bay as down, with a **Restart** button, and a `/mcp` reconnect of the session's own bay is no longer held.
- A session whose bay another session took while its server was stopped (after a sleep, a crash or a long pause) moves to the first free bay instead of showing the bay as down, and says so. With every bay held it says it has no bay; the other session's server is never touched.

## 0.1.0

First release.

- Four bays (red, blue, green, amber), each a controlled browser with its own persistent profile, so a login survives across sessions.
- One bay per session: a new session takes the first free bay; `/bay <name>` moves it and gives the old one back. A bay frees itself when its session ends.
- The band above the prompt: the bay in its colour, driver, visible or headless, and what it is for, with Focus (brings the window to the front, reopening it if closed) and Bays.
- `/bays`: every bay, who holds it and what each session uses it for, with Take for free bays.
- Agent tools `bay_info` and `bay_describe`: record the app, URL, dev-server port and notes, and see the ports other sessions took.
- Drivers: Chrome (chrome-devtools-mcp) by default, Firefox (firefox-devtools-mcp) built in, any MCP server through `drivers` in the config.
- Chrome bays get a toolbar in the bay's colour.
- An idle bay's browser closes after ten minutes and reopens on the next browser call.
- `holdServers` keeps other browser MCP servers out of sessions, so agents use their bay only.
