export type Bay = {
  id: string
  name: string
  color: string
  emoji: string
  headless: boolean
  /** Key of a driver in config.json: the MCP server that runs this bay's browser. */
  driver?: string
  /** What this bay is for: the app under test, its URL, free notes. */
  app?: string
  url?: string
  port?: string
  notes?: string
}

export type Driver = {
  label?: string
  command: string
  args?: string[]
  headlessArgs?: string[]
  theme?: string | null
  /** Text identifying the browser's main process; {profile} is filled in. */
  process?: string | null
  /** A path that must exist before the driver starts (the browser app it runs). */
  requires?: string
  /** The browser is shared by every bay (ego lite agent spaces): never closed when idle or found by profile. */
  shared?: boolean
}

export type Assigned = Bay & {
  server: string
  /** The PID of the server this session started for the bay (its launcher records it). */
  pid?: string
}

/** Per-session instructions; each field overrides the bay's own. */
export type Brief = { app?: string; url?: string; port?: string; notes?: string }

/** allowed: an allow rule skips auto-mode review; none: no rule; held: a deny or ask rule wins; unreadable: the user settings could not be read. */
export type RuleState = 'allowed' | 'none' | 'held' | 'unreadable'

export type BayRow = Bay & {
  state: 'mine' | 'taken' | 'free'
  holderPid?: string
  /** When the holding session last called its browser (run/<bay>.used), epoch ms. */
  usedAt?: number
  isChromeRunning: boolean
  /** This session's own bay whose server has stopped. */
  isDown?: boolean
  /** What the user settings say about this bay's tools under auto mode. */
  ruleState: RuleState
  /** What the holding session says it uses the bay for. */
  brief?: Brief
}

declare module 'claude-code' {
  interface PluginState {
    'browser-bays': {
      assigned: Shaped<Assigned | null>
      brief: Brief
      briefSent: string | null
      retired: string[]
      rows: BayRow[]
      note: string | null
      /** The bay whose Free the pane is asking to confirm. */
      freeing: string | null
      /** This session's bay whose server has stopped and did not restart. */
      down: string | null
    }
  }
}
