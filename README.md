<p align="center"><img src="assets/icon.png" width="160" alt=""></p>

# browser-bays

[Website](https://pelayomendez.github.io/browser-bays/) · [Changelog](CHANGELOG.md)

A Claude Code plugin that parks each session in its own coloured, persistent browser bay, so parallel agents test in parallel without sharing a browser, a login or a port.

## Why

Run two or three Claude Code sessions that check UI at the same time and they end up in the same controlled browser: one locks the profile, another loses its login, a third navigates away from the page someone else was testing. Juggling several browser MCP servers by hand (`chrome-devtools`, `chrome-devtools-2`, …) and telling each session which one is its own does not scale.

browser-bays gives every session its own **bay**: a browser with its own persistent profile, its own colour and its own description. You log in once per bay and always know which window belongs to which session.

## What it does

**A band above the prompt** shows the session's bay in its colour, its driver, whether it is visible or headless, and what it is for:

```
● bay red · chrome · visible · Projects → http://localhost:3001 → :3001   [Focus] [Bays]
```

`[Focus]` brings the bay's window to the front, and reopens it if you closed it.

**`/bays`** (or `[Bays]`) lists every bay, who holds it and what each session said it is using it for:

```
● red    this session · chrome-devtools · visible · browser open · used 2 min ago
         app: Projects · url: http://localhost:3001 · port 3001
● blue   held (pid 87142) · chrome-devtools · visible · used 3 h ago   [Free]
         app: Scene Builder · url: http://localhost:3002 · port 3002
● green  free · chrome-devtools · visible                          [Take]
```

- **Taken when needed.** A new session holds no bay. When an agent needs a browser it calls the `bay_claim` tool and gets the first free bay (or a named one); `/bay blue` takes or moves to a bay by hand. One bay per session at most.
- **Given back when idle.** A session that has not called its browser for 30 minutes gives its bay back, so a terminal left open overnight holds nothing. Its description goes with it; `bay_claim` takes a bay again. A bay is also freed when its session ends.
- **Shows who is really using it.** `/bays` and `bay_info` say when each holder last called its browser ("used 3 h ago", "never used").
- **Persistent.** Each bay keeps its own browser profile under `~/.browser-bays/profiles/`, so logins survive across sessions.
- **Coloured.** Chrome bays get a toolbar in the bay's colour, and the window title carries its name.
- **Described.** Agents record the app, URL, dev-server port and notes with the `bay_describe` tool and check the ports other sessions took with `bay_info`. The bay's description reaches the model with your next message whenever it changes.
- **Light.** An idle bay's browser closes after ten minutes without a browser call and reopens, still logged in, on the next one.
- **Any driver.** Chrome (chrome-devtools-mcp) by default; ego lite agent spaces (Citro Labs) and Firefox (firefox-devtools-mcp) built in; or any MCP server you add.

## Browser support

| Browser | Driver | What a bay is |
| --- | --- | --- |
| **Chrome** (default) | `chrome-devtools` | Its own Chrome window and profile, the toolbar in the bay's colour. |
| **ego lite agent spaces** (recommended) | `ego-lite` | An agent space in ego lite, named after the bay. Every bay lives in one ego window, in its bottom bar; ego shows the agent's cursor with a label on each click, and the agent can hand the space to you for a login or 2FA and take it back. One browser for all bays, so the lightest on memory. |
| **Firefox** | `firefox-devtools` | Its own Firefox with its own profile. |
| Anything else | your own | Any browser MCP server you add under `drivers`. |

Pick a bay's browser with `/bay driver <driver>`; it applies from the bay's next start. Details per driver under [Drivers](#drivers).

## Install

```
/plugin marketplace add pelayomendez/browser-bays
/plugin install browser-bays@pelayomendez-browser-bays
```

Requires Claude Code 2.1.330 or newer, Node.js (for `npx`) and the browser of your bays: Chrome by default, or [ego lite](https://lite.ego.app/) or Firefox. Focus uses `osascript` on macOS; elsewhere it falls back to the browser's own bring-to-front.

To keep your own browser MCP servers out of sessions, so agents only use their bay, list them under `holdServers` (below).

## Commands

| Command | What it does |
| --- | --- |
| `/bay` | This session's bay: driver, mode, app, URL, port, notes |
| `/bay <name>` | Take that bay (moving from the current one) |
| `/bay focus` | Bring the bay's window to the front |
| `/bay allow` | Which bays auto mode lets agents drive, and the rule for each |
| `/bay free <name> [--yes]` | Show who holds a bay and what for; with `--yes`, free it (below) |
| `/bay app\|url\|port\|notes <text>` | Describe what this session uses the bay for |
| `/bay save` | Keep that description as the bay's default |
| `/bay headless on\|off` | Run the bay without a window (from its next start) |
| `/bay driver [name]` | Show or change the bay's driver (from its next start) |
| `/bays` | All bays, who holds each, what for |

## Freeing a bay

A bay frees itself when its session ends, and when its session goes `releaseMinutes` without a browser call. A session that hangs, or holds a bay you need right now, keeps it until then. **Free** on a held bay in `/bays` (or `/bay free <name>`) first shows who holds it: the PID of its browser server and the app and notes its session recorded. Confirm (**Free it**, or `/bay free <name> --yes`) and the plugin:

- stops the bay's browser server with SIGTERM, by the PID in `~/.browser-bays/run/<bay>.pid`, and only when that PID's command line still names the bay's profile; a PID that now belongs to something else is left alone;
- removes `run/<bay>.pid` and resets `run/<bay>.brief.json` to `{}`.

Any session can then take the bay. The session that held it loses its browser tools until it takes a bay again. Freeing this session's own bay needs `--own` as well: `/bay free <name> --own --yes`.

## Permissions under auto mode

In auto mode a classifier reviews each tool call that no permission rule covers. Looking at a page (navigate, snapshot, screenshot) usually passes; editing through it (a click on Save or Remove, Enter to commit a field) can be refused as a destructive action. The fix is an allow rule per bay in your user settings (`~/.claude/settings.json`, or `$CLAUDE_CONFIG_DIR/settings.json`), because [allow rules resolve before the classifier](https://code.claude.com/docs/en/permission-modes.md#how-the-classifier-evaluates-actions):

```json
"permissions": {
  "allow": [
    "mcp__plugin_browser-bays_bay-1__*",
    "mcp__plugin_browser-bays_bay-2__*"
  ]
}
```

`/bay allow` lists each bay with its rule and what your user settings say about it (allowed, no rule, a deny or ask rule, or unreadable). In `/bays`, **Allow** on a bay shows its rule; add it to `permissions.allow` with `/permissions`. The plugin reads your user settings through Claude Code's settings API and never writes them: plugins may not write settings (an organization policy can refuse even reading the file directly), so adding the rule is always your step. If a deny or ask rule already covers the bay (those win over allow), Allow says so. Rules in project or managed settings are not shown.

- **Per bay, not per plugin.** Claude Code has no allow glob across servers (`mcp__plugin_browser-bays_*` is skipped), so the rule names one bay. That is also the useful scope: the risk lives in a bay's profile and the logins in it. Leave a bay unallowed if it is logged in somewhere you do not want agents clicking unattended.
- **Bays are shared.** A rule follows the bay, not the session: every session that takes that bay, now or later, drives it without review.
- **Subagents need the rule.** Under auto mode the classifier judges a subagent's calls with [the main session's allow rules](https://code.claude.com/docs/en/sub-agents.md#control-subagent-capabilities), so a settings rule covers them.
- **One-off approvals don't stick.** Approving a refused call covers what that approval named. In practice that was the exact call, page id included, and the page id changes whenever the bay's browser restarts, so it did not match the next call or reach a subagent.
- **Reads only.** To let agents look but still review edits, allow single tools instead of `__*`, e.g. `mcp__plugin_browser-bays_bay-2__take_snapshot`. Leave `evaluate_script` out: it runs any script, clicks included. Tool names follow the bay's driver.

## Config

`~/.browser-bays/config.json`, written on first use (`BROWSER_BAYS_HOME` moves the folder):

```json
{
  "claimOn": "demand",
  "releaseMinutes": 30,
  "idleMinutes": 10,
  "holdServers": ["chrome-devtools"],
  "bays": [
    { "id": "bay-1", "name": "red", "color": "#E5484D", "emoji": "🔴", "headless": false,
      "driver": "chrome-devtools", "app": "Projects", "url": "http://localhost:3001" }
  ]
}
```

- `claimOn`: `demand` (default): a session takes a bay when an agent calls `bay_claim`. `start`: every new interactive session takes the first free bay at once, as before.
- `autoAssign`: with `claimOn: "start"`, `false` stops that; bays are then taken with `/bay <name>` or `bay_claim`.
- `releaseMinutes`: give the bay back after this many minutes without a browser call (`0` keeps it for the whole session).
- `idleMinutes`: close an idle bay's browser after this many minutes, keeping the bay (`0` keeps it open).
- `holdServers`: other MCP servers to keep out of every session.
- Bay ids `bay-1` … `bay-8` are fixed by the plugin; names, colours, drivers, modes and descriptions are yours.

## Drivers

A bay's `driver` picks the MCP server that runs its browser. Add your own under `drivers`:

```json
"drivers": {
  "my-browser": {
    "label": "My browser MCP",
    "command": "npx",
    "args": ["-y", "my-browser-mcp@latest", "--profile", "{profile}"],
    "headlessArgs": ["--headless"],
    "process": "{profile}"
  }
}
```

`{profile}`, `{name}`, `{emoji}` and `{color}` are filled in per bay; `process` identifies the browser's main process for Focus and the idle close; `requires` names a path that must exist (the browser app), so a missing browser fails with a clear message instead of a timeout. Each driver has its own tool names, so the model reads the bay's tools as they are.

### ego lite

`ego-lite` makes the bay an **ego agent space** instead of a browser of its own. ego lite (Citro Labs) is a Chromium browser built for agents: a space shows as the agent's, with its cursor and a label for each click, and the agent can hand the space to you for a login or 2FA and take it back when you say so. Every ego bay is a space, named after the bay (`🔴 bay red`), in the one ego lite that runs ego's agent service: only one ego lite per Mac can, so the bays share that browser and its memory. The bay's space closes when its session lets the bay go.

The bay's tools are its own MCP server (`server/ego-bay-mcp.mjs`) over the `ego-browser` CLI: `navigate`, `snapshot`, `screenshot`, `click` (with the label ego shows), `fill`, `press`, `pages`, `new_page`, `select_page`, `close_page`, `hand_off`, `take_back`, `focus`, and `run_script` for the rest of the ego API (see the ego-browser skill). Allow rules work as for any bay.

- **Needs** ego lite at `/Applications/ego lite.app` and its `ego-browser` CLI (`~/.local/bin`). If ego lite is not running, the first call opens it.
- **Profile.** Spaces open in ego's default profile, so logins are the ones in ego, shared by every ego bay. To keep bays apart from your own browsing, create a profile in ego and add `"--ego-profile", "<profileId>"` to the driver's `args` (ids from `profiles()` in the ego-browser skill); it applies when a space is created.
- **One ego.** An ego lite started with its own `--user-data-dir` (as the earlier version of this driver did, under chrome-devtools-mcp) takes the agent service if it starts first; close it. A `config.json` that still carries that earlier `ego-lite` driver is ignored in favour of this one.
- **Idle close and Focus.** The bay never closes ego when idle (it is shared); Focus brings ego to the front on the bay's page.

## How it works

The plugin declares one MCP server per bay. At session start it holds every bay server back, then connects only the bay the session takes. The bay's launcher refuses any dial the session did not ask for and records its PID in `~/.browser-bays/run/`, which is how other sessions see the bay as held and how it frees itself. Descriptions are shared through the same folder.

## License

MIT
