import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import { isHeld, releaseCheck } from './register.js'

const BAND = {
  plugin: 'browser-bays',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 3,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 3 },
    view: {},
  },
} as const

test('a session without a bay says so above the prompt, on every surface', async $ => {
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /no browser bay/ }))?.text).toContain('no browser bay')
    await ui.unmount()
  }
})

test('a session with a bay shows it, its mode and what it is for', async ($, on) => {
  on('state.get', (_, e) => {
    return (
    e.key === 'assigned'
      ? {
          value: {
            value: {
              shape: 'assigned-1',
              value: {
              id: 'bay-2', name: 'blue', color: '#0090FF', emoji: '🔵', headless: false,
              driver: 'chrome-devtools', url: 'http://localhost:3002', server: 'plugin:browser-bays:bay-2',
              },
            },
            version: 1,
          },
        }
      : { value: { version: 0 } }
    ) as never
  })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /bay blue/ }))?.text).toContain('bay blue')
  expect((await ui.find({ type: 'Text', text: /visible/ }))?.text).toContain('localhost:3002')
  expect(await ui.find({ type: 'Button', key: 'focus' })).toBeDefined()
  await ui.unmount()
})

test('the bays pane offers Allow only on bays auto mode would still review', async ($, on) => {
  const row = { color: '#0090FF', emoji: '🔵', headless: false, driver: 'chrome-devtools', isChromeRunning: false }
  on('state.get', (_, e) => {
    return (
      e.key === 'rows'
        ? {
            value: {
              value: [
                { ...row, id: 'bay-1', name: 'red', state: 'free', ruleState: 'allowed' },
                { ...row, id: 'bay-2', name: 'blue', state: 'free', ruleState: 'none' },
              ],
              version: 1,
            },
          }
        : { value: { version: 0 } }
    ) as never
  })

  const ui = await $.ui.mount({
    plugin: 'browser-bays',
    component: 'Pane',
    requestId: 'browser-bays',
    surface: 'terminal',
    props: { bodyColumns: 120, view: {} },
  } as never)
  expect(await ui.find({ type: 'Button', key: 'allow-bay-2' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'allow-bay-1' })).toBeUndefined()
  await ui.unmount()
})

test('a pane row whose bay a deny or ask rule covers says so and offers no Allow', async ($, on) => {
  on('state.get', (_, e) => {
    return (
      e.key === 'rows'
        ? {
            value: {
              value: [{ id: 'bay-2', name: 'blue', color: '#0090FF', emoji: '🔵', headless: false, state: 'free', isChromeRunning: false, ruleState: 'held' }],
              version: 1,
            },
          }
        : { value: { version: 0 } }
    ) as never
  })
  const ui = await $.ui.mount({ plugin: 'browser-bays', component: 'Pane', requestId: 'browser-bays', surface: 'terminal', props: { bodyColumns: 120, view: {} } } as never)
  expect(await ui.find({ type: 'Button', key: 'allow-bay-2' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /deny or ask rule/ }))?.text).toContain('deny or ask rule')
  await ui.unmount()
})

const PANE = { plugin: 'browser-bays', component: 'Pane', requestId: 'browser-bays', surface: 'terminal', props: { bodyColumns: 120, view: {} } } as never
const BLUE_ROW = { id: 'bay-2', name: 'blue', color: '#0090FF', emoji: '🔵', headless: false, state: 'free', isChromeRunning: false, ruleState: 'none' }
const RULE = 'mcp__plugin_browser-bays_bay-2__*'

// Stubs what the hooks reach outside the engine: the shell (HOME), files under
// ~/.browser-bays, and the user settings through $.settings.read. Records every
// file write and toast.
function stubWorld(on: On, settings: () => unknown) {
  const writes: string[] = []
  const toasts: string[] = []
  const reads: string[] = []
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: string; message?: string }).text ?? (e as { message?: string }).message ?? e))
    return { value: undefined } as never
  })
  on('process.run', (_, e) => {
    const argv = (e as { argv?: string[]; command?: string[] }).argv ?? (e as { command?: string[] }).command ?? []
    const out = argv[0] === 'printenv' && argv[1] === 'HOME' ? '/home/t\n' : ''
    return { value: { stdout: out, stderr: '', exitCode: 1 } } as never
  })
  on('fs.read', (_, e) => {
    reads.push(String((e as { path?: string }).path))
    return { value: '{}' } as never
  })
  on('fs.write', (_, e) => {
    writes.push(String((e as { path?: string }).path))
    return { value: undefined } as never
  })
  on('settings.read', () => ({ value: settings() }) as never)
  on('ui.open', () => ({ value: undefined }) as never)
  return { writes, toasts, reads }
}

for (const [label, settings] of [
  ['no rule yet', () => ({ env: { A: '1' }, permissions: { allow: ['Bash(ls)'] } })],
  ['string permissions', () => ({ permissions: 'x' })],
  ['a read that throws', () => { throw new Error('a Claude Code settings file is not for plugins outside policy to write') }],
] as const) {
  test(`Allow with ${label} writes nothing and names the rule and /permissions`, async ($, on) => {
    let stub = true
    on('state.get', (_, e, next) => {
      if (!stub) return next(e)
      return (e.key === 'rows' ? { value: { value: [BLUE_ROW], version: 1 } } : { value: { version: 0 } }) as never
    })
    const world = stubWorld(on, settings)
    const ui = await $.ui.mount(PANE)
    expect(await ui.find({ type: 'Button', key: 'allow-bay-2' })).toBeDefined()
    stub = false
    await (ui as unknown as { press: (q: unknown) => Promise<void> }).press({ type: 'Button', key: 'allow-bay-2' })
    expect(world.writes.filter(p => p.includes('settings'))).toEqual([])
    expect(world.reads.filter(p => p.includes('settings'))).toEqual([])
    const told = world.toasts.join('\n')
    expect(told).toContain(RULE)
    expect(told).toContain('/permissions')
    await ui.unmount()
  })
}

test('/bay allow lists each bay\'s rule state from the user settings', async ($, on) => {
  stubWorld(on, () => ({ permissions: { allow: ['mcp__plugin_browser-bays_bay-1__*'], deny: ['mcp__plugin_browser-bays_bay-3'] } }))
  const res = await $.command.run({ command: 'bay', args: 'allow' } as never)
  const text = String((res as { text?: string }).text)
  expect(text).toMatch(/red\s+allowed/)
  expect(text).toMatch(/blue\s+no rule/)
  expect(text).toMatch(/green\s+deny\/ask rule/)
  expect(text).toContain('/permissions')
})

test('/bays answers with text when the user settings are unreadable', async ($, on) => {
  stubWorld(on, () => { throw new Error('refused') })
  const res = await $.command.run({ command: 'bays', args: '' } as never)
  expect(typeof (res as { text?: string }).text).toBe('string')
  expect((res as { text?: string }).text).toContain('All bays:')
  expect((res as { text?: string }).text).toContain('- red: free')
})

type TestOn = Parameters<TestBody>[1]
type Engine = Parameters<TestBody>[0]

// A slash command as the person types it at the prompt.
const slash = ($: Engine, command: string, args = '') =>
  $.command.run({ command, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 120 } })

// A machine with green (bay-3) held by another session's live server, and the
// organization's sec-default guard: any process call naming a settings file is
// refused, as it is in a session (that refusal broke /bay, /bays and bay_info).
function world(on: TestOn, opts: { command?: string; isAlive?: boolean } = {}) {
  const run = '/home/t/.browser-bays/run'
  const files = new Map<string, string>([
    [`${run}/bay-3.pid`, '300'],
    [`${run}/bay-3.brief.json`, JSON.stringify({ app: 'Scene Builder', notes: 'night run' })],
  ])
  const signals: string[][] = []
  const command = opts.command ?? 'npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/bay-3 --chromeArg=--window-name=green'
  const isAlive = opts.isAlive ?? true
  const ok = (stdout = '', exitCode = 0) => ({ value: { stdout, stderr: '', exitCode, isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    const argv = e.argv
    if (argv.some(a => a.includes('settings.json'))) throw new Error('a Claude Code settings file is not for plugins outside policy to write; read settings with $.settings.read')
    if (argv[0] === 'printenv') return ok(argv[1] === 'HOME' ? '/home/t\n' : '')
    if (argv[0] === 'kill' && argv[1] === '-0') return ok('', isAlive && argv[2] === '300' ? 0 : 1)
    if (argv[0] === 'kill') {
      signals.push([...argv])
      return ok()
    }
    if (argv[0] === 'ps' && argv.includes('-p')) return isAlive && argv.at(-1) === '300' ? ok(`${command}\n`) : ok('', 1)
    if (argv[0] === 'rm') {
      files.delete(argv.at(-1) ?? '')
      return ok()
    }
    return ok()
  })
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('settings.read', () => ({ value: { permissions: { allow: ['mcp__plugin_browser-bays_bay-1__*'] } } }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('ui.toast', () => ({ value: undefined }) as never)
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.invalidate', () => ({ value: undefined }) as never)
  return { files, signals, run }
}

test('/bays, /bay <name>, /bay allow and bay_info answer while settings files are closed to plugins', async ($, on) => {
  world(on)
  expect((await slash($, 'bays')).text).toContain('All bays:')
  expect((await slash($, 'bay', 'green')).text).toContain('held by another session')
  const allow = (await slash($, 'bay', 'allow')).text ?? ''
  expect(allow).toContain('red    allowed')
  expect(allow).toContain('blue   no rule')
  const info = await $.tool.run({ tool: 'mcp__browser-bays__bay_info' } as never)
  expect(JSON.stringify(info)).toContain('green: another session')
})

test('/bay free shows who holds a bay and frees it only on --yes', async ($, on) => {
  const { files, signals, run } = world(on)
  const ask = (await slash($, 'bay', 'free green')).text ?? ''
  expect(ask).toContain('held by pid 300')
  expect(ask).toContain('app: Scene Builder')
  expect(ask).toContain('/bay free green --yes')
  expect(signals).toEqual([])

  const done = (await slash($, 'bay', 'free green --yes')).text ?? ''
  expect(done).toContain('Bay green freed')
  expect(signals).toEqual([['kill', '-TERM', '300']])
  expect(files.has(`${run}/bay-3.pid`)).toBe(false)
  expect(files.get(`${run}/bay-3.brief.json`)).toBe('{}')
})

test('/bay free never signals a PID that is no longer the bay server', async ($, on) => {
  const { files, signals, run } = world(on, { command: 'node /somewhere/else.js --userDataDir /home/t/.browser-bays/profiles/bay-30' })
  const done = (await slash($, 'bay', 'free green --yes')).text ?? ''
  expect(done).toContain("no longer this bay's server")
  expect(signals).toEqual([])
  expect(files.has(`${run}/bay-3.pid`)).toBe(false)
})

test('/bay free clears a bay whose server already exited', async ($, on) => {
  const { files, signals, run } = world(on, { isAlive: false })
  const done = (await slash($, 'bay', 'free green --yes')).text ?? ''
  expect(done).toContain('had already exited')
  expect(signals).toEqual([])
  expect(files.get(`${run}/bay-3.brief.json`)).toBe('{}')
})

test("/bay free refuses this session's own bay unless --own", async ($, on) => {
  const { signals } = world(on)
  // Green is this session's until the plugin writes `assigned`.
  let isMine = true
  on('state.set', (_, e, next) => {
    if (e.key === 'assigned') isMine = false
    return next(e)
  })
  on('state.get', (_, e, next) =>
    isMine && e.key === 'assigned'
      ? ({
          value: {
            value: { shape: 'assigned-1', value: { id: 'bay-3', name: 'green', color: '#30A46C', emoji: '🟢', headless: false, server: 'plugin:browser-bays:bay-3' } },
            version: 1,
          },
        } as never)
      : next(e),
  )
  const text = (await slash($, 'bay', 'free green --yes')).text ?? ''
  expect(text).toContain("this session's own bay")
  expect(signals).toEqual([])
  const own = (await slash($, 'bay', 'free green --own --yes')).text ?? ''
  expect(own).toContain('Bay green freed')
  expect(signals).toEqual([['kill', '-TERM', '300']])
})

test('the bays pane frees a held bay after showing who holds it', async ($, on) => {
  const { signals } = world(on)
  await slash($, 'bays')
  const ui = await $.ui.mount({ plugin: 'browser-bays', component: 'Pane', requestId: 'browser-bays', surface: 'terminal', props: { bodyColumns: 160, view: {} } } as never)
  const press = (key: string) => (ui as unknown as { press: (q: unknown) => Promise<void> }).press({ type: 'Button', key })
  expect(await ui.find({ type: 'Button', key: 'free-bay-1' })).toBeUndefined()
  await press('free-bay-3')
  expect((await ui.find({ type: 'Text', text: /Free bay green\?/ }))?.text).toContain('Scene Builder')
  expect(signals).toEqual([])
  await press('free-confirm-bay-3')
  expect(signals).toEqual([['kill', '-TERM', '300']])
  expect(await ui.find({ type: 'Button', key: 'free-bay-3' })).toBeUndefined()
  await ui.unmount()
})

// A policy plugin refuses any process that names a settings file; the refusal
// rejects the call, as a test hook that throws does.
const POLICY = 'a Claude Code settings file is not for plugins outside policy to write'

function host(on: On, refuse: (argv: string[]) => string | null) {
  on('process.run', (_, e) => {
    const argv = (e as { argv?: string[] }).argv ?? []
    const why = refuse(argv)
    if (why) throw new Error(why)
    const out = argv[0] === 'printenv' && argv[1] === 'HOME' ? '/home/t\n' : ''
    return { value: { stdout: out, stderr: '', exitCode: 1 } } as never
  })
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('fs.exists', () => ({ value: false }) as never)
  on('settings.read', () => ({ value: { permissions: { allow: [] } } }) as never)
  on('ui.open', () => ({ value: { isDrawn: true } }) as never)
}

test('under a policy that refuses processes naming a settings file, /bay allow, /bays and bay_info still answer', async ($, on) => {
  host(on, argv => (argv.some(a => a.includes('settings.json')) ? POLICY : null))
  const allow = await $.command.run({ command: 'bay', args: 'allow' } as never)
  expect(allow.text).toContain('mcp__plugin_browser-bays_bay-1__*')
  expect(allow.text).toContain('no rule')
  expect((await $.command.run({ command: 'bays', args: '' } as never)).text).toContain('All bays:')
  const info = await $.tool.call({ tool: 'mcp__browser-bays__bay_info' } as never)
  expect(JSON.stringify(info)).toContain('All bays:')
})

test('a helper that throws gets an answer naming what failed, not silence', async ($, on) => {
  host(on, () => 'ps: cannot start')
  const bays = await $.command.run({ command: 'bays', args: '' } as never)
  expect(bays.text).toContain('browser-bays: /bays failed')
  expect(bays.text).toContain('process.run')
  expect((await $.command.run({ command: 'bay', args: 'allow' } as never)).text).toContain('browser-bays: /bay allow failed')
  const info = await $.tool.call({ tool: 'mcp__browser-bays__bay_info' } as never)
  expect(JSON.stringify(info)).toContain('browser-bays: bay_info failed')
})

// This session holds red (bay-1); the server its launcher recorded (pid 84407)
// has died. A reconnect starts a new launcher, recorded as pid 500.
const RED = { id: 'bay-1', name: 'red', color: '#E5484D', emoji: '🔴', headless: false, server: 'plugin:browser-bays:bay-1', pid: '84407' }

function deadRed(on: TestOn, opts: { connect?: 'ok' | 'fail' } = {}) {
  const run = '/home/t/.browser-bays/run'
  const files = new Map<string, string>([[`${run}/bay-1.pid`, '84407']])
  const alive = new Map<string, string>()
  const signals: string[][] = []
  const dials: { server: string; origin: string; hadWant: boolean }[] = []
  const toasts: string[] = []
  const clock = { now: 1_765_000_000_000 }
  const ok = (stdout = '', exitCode = 0) => ({ value: { stdout, stderr: '', exitCode, isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    const argv = e.argv
    if (argv[0] === 'printenv') return ok(argv[1] === 'HOME' ? '/home/t\n' : '')
    if (argv[0] === 'kill' && argv[1] === '-0') return ok('', alive.has(argv[2] ?? '') ? 0 : 1)
    if (argv[0] === 'kill') {
      signals.push([...argv])
      return ok()
    }
    if (argv[0] === 'rm') {
      for (const path of argv.slice(1).filter(p => !p.startsWith('-'))) files.delete(path)
      return ok()
    }
    if (argv[0] === 'ps' && argv.includes('-p')) {
      const command = alive.get(argv.at(-1) ?? '')
      return command ? ok(`${command}\n`) : ok('', 1)
    }
    return ok()
  })
  on('fs.read', (_, e) => {
    const text = files.get(e.path)
    if (text === undefined) throw new Error(`ENOENT ${e.path}`)
    return { value: text }
  })
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  // Beneath the plugin's hook: the engine's dial, as the launcher would claim.
  on('mcp.connect', (_, e, next) => {
    const id = e.server.split(':').at(-1) ?? e.server
    const hadWant = files.has(`${run}/${id}.want`)
    dials.push({ server: e.server, origin: next.origin.plugin, hadWant })
    if (opts.connect === 'fail' || !hadWant) return { value: { isConnected: false, reason: 'failed', message: 'Connection closed' } } as never
    const pid = String(500 + Number(id.split('-').at(-1)) - 1)
    files.delete(`${run}/${id}.want`)
    files.set(`${run}/${id}.pid`, pid)
    alive.set(pid, `npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/${id} --chromeArg=--window-name=${id}`)
    return { value: { isConnected: true, server: `plugin:browser-bays:${id}` } } as never
  })
  on('settings.read', () => ({ value: { permissions: { allow: [] } } }) as never)
  on('clock.now', () => ({ value: clock.now }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text?: string }).text ?? ''))
    return { value: undefined } as never
  })
  on('ui.status', () => ({ value: undefined }) as never)
  on('ui.invalidate', () => ({ value: undefined }) as never)
  return { files, alive, signals, dials, toasts, run, clock }
}

// Red is this session's: `assigned` starts as RED and follows the plugin's writes.
const holdRed = (on: TestOn) => {
  let stored: unknown = { shape: 'assigned-1', value: RED }
  let version = 1
  on('state.get', (_, e, next) => (e.key === 'assigned' ? ({ value: { value: stored, version } } as never) : next(e)))
  on('state.set', (_, e, next) => {
    if (e.key !== 'assigned') return next(e)
    stored = (e as { value: unknown }).value
    version += 1
    return { value: { isSet: true, version } } as never
  })
}

// The test engine has no mcp noun and a test hook may not dial, so the gate
// /mcp's reconnect meets is checked directly, on a $ holding red.
function gate$(alive: boolean) {
  let stored: unknown = { shape: 'assigned-1', value: RED }
  let version = 1
  const writes = new Map<string, string>()
  const $ = {
    state: {
      get: async (e: { key: string }) => (e.key === 'assigned' ? { value: stored, version } : { value: undefined, version: 0 }),
      set: async (e: { key: string; value: unknown }) => {
        if (e.key === 'assigned') stored = e.value
        version += 1
        return { isSet: true, version }
      },
    },
    process: {
      run: async (argv: string[]) => {
        const out = (stdout = '', exitCode = 0) => ({ stdout, stderr: '', exitCode })
        if (argv[0] === 'printenv') return out(argv[1] === 'HOME' ? '/home/t\n' : '')
        if (argv[0] === 'ps') return alive ? out('npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/bay-1\n') : out('', 1)
        return out()
      },
    },
    fs: {
      read: async (path: string) => {
        if (path.endsWith('/run/bay-1.pid')) return '84407'
        throw new Error(`ENOENT ${path}`)
      },
      write: async (path: string, text: string) => {
        writes.set(path, text)
      },
    },
  }
    return { $: $ as never, writes }
}

test("a /mcp reconnect of this session's own bay is not held, and leaves a fresh claim", async () => {
  const g = gate$(false)
  expect(await isHeld(g.$, 'plugin:browser-bays:bay-1')).toBe(false)
  expect(g.writes.has('/home/t/.browser-bays/run/bay-1.want')).toBe(true)
})

test('other bays stay held while this session holds red', async () => {
  const g = gate$(true)
  expect(await isHeld(g.$, 'plugin:browser-bays:bay-2')).toBe(true)
  expect(await isHeld(g.$, 'plugin:browser-bays:bay-1')).toBe(false)
  // Its server still runs: no new claim is left for a second launcher.
  expect(g.writes.size).toBe(0)
})

test('/bay red with a dead recorded server reconnects it and says so', async ($, on) => {
  const w = deadRed(on)
  holdRed(on)
  const text = (await slash($, 'bay', 'red')).text ?? ''
  expect(text).toContain("Bay red's server had stopped; restarted it.")
  expect(text).toContain('This session is on bay red')
  expect(w.dials.map(d => d.origin)).toEqual(['browser-bays'])
  expect(w.signals).toEqual([])
  // Healthy now: the new server is the session's own.
  expect((await slash($, 'bay', 'red')).text).toContain('its server is running')
  expect(w.dials.length).toBe(1)
})

test('/bay red whose restart fails reports the bay down and how to recover', async ($, on) => {
  const w = deadRed(on, { connect: 'fail' })
  holdRed(on)
  const text = (await slash($, 'bay', 'red')).text ?? ''
  expect(text).toContain('Bay red is down')
  expect(text).toContain('Connection closed')
  expect(text).toContain('/mcp')
  expect(text).not.toContain('Now on')
  expect(text).not.toContain('This session is on')
  expect(w.signals).toEqual([])
})

test('bay_info and the band show a dead bay that will not restart as down', async ($, on) => {
  deadRed(on, { connect: 'fail' })
  holdRed(on)
  const info = JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_info' } as never))
  expect(info).toContain('red: this session, server down')
  expect(info).toContain('Bay red is down')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /server down/ }))?.text).toContain('server down')
  expect(await ui.find({ type: 'Button', key: 'restart' })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'focus' })).toBeUndefined()
  await ui.unmount()
})

test('a bay another session took after this server died is not dialed again', async ($, on) => {
  const w = deadRed(on)
  w.files.set(`${w.run}/bay-1.pid`, '700')
  w.alive.set('700', 'npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/bay-1')
  holdRed(on)
  const text = (await slash($, 'bay', 'red')).text ?? ''
  expect(text).toContain('Another session took bay red')
  expect(w.dials.map(d => d.server)).not.toContain('bay-1')
})

// Red's server died and another session took red meanwhile (pid 700).
function redTaken(on: TestOn) {
  const w = deadRed(on)
  w.files.set(`${w.run}/bay-1.pid`, '700')
  w.alive.set('700', 'npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/bay-1')
  holdRed(on)
  return w
}

test('a session whose bay was taken while its server was down moves to the first free bay', async ($, on) => {
  const w = redTaken(on)
  const text = (await slash($, 'bay', 'red')).text ?? ''
  expect(text).toContain('Another session took bay red')
  expect(text).toContain('moved to bay blue')
  expect(w.dials.map(d => d.server)).toEqual(['bay-2'])
  // The other session's server is left alone.
  expect(w.signals).toEqual([])
  const info = JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_info' } as never))
  expect(info).toContain('blue: this session')
  expect(info).not.toContain('red: this session')
})

test('a session whose bay was taken while every other bay is held says it has no bay', async ($, on) => {
  const w = redTaken(on)
  for (const i of [2, 3, 4, 5, 6, 7, 8]) {
    const pid = String(700 + i)
    w.files.set(`${w.run}/bay-${i}.pid`, pid)
    w.alive.set(pid, `npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/bay-${i}`)
  }
  const info = JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_info' } as never))
  expect(info).toContain('Another session took bay red')
  expect(info).toContain('every bay is held')
  expect(info).not.toContain('red: this session')
  expect(info).not.toContain('server down')
  expect(w.dials).toEqual([])
  expect(w.signals).toEqual([])
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /no browser bay/ }))?.text).toContain('no browser bay')
  await ui.unmount()
})

test('/bay driver ego-lite is accepted without any driver in config.json', async ($, on) => {
  world(on)
  on('state.get', (_, e, next) =>
    e.key === 'assigned'
      ? ({
          value: {
            value: { shape: 'assigned-1', value: { id: 'bay-2', name: 'blue', color: '#0090FF', emoji: '🔵', headless: false, server: 'plugin:browser-bays:bay-2' } },
            version: 1,
          },
        } as never)
      : next(e),
  )
  expect((await slash($, 'bay', 'driver')).text).toContain('ego-lite (ego lite (agent spaces))')
  expect((await slash($, 'bay', 'driver ego-lite')).text).not.toContain('No driver')
})

// This session starts with no bay; `assigned` follows the plugin's writes.
const holdNone = (on: TestOn) => {
  let stored: unknown = { shape: 'assigned-1', value: null }
  let version = 1
  on('state.get', (_, e, next) => (e.key === 'assigned' ? ({ value: { value: stored, version } } as never) : next(e)))
  on('state.set', (_, e, next) => {
    if (e.key !== 'assigned') return next(e)
    stored = (e as { value: unknown }).value
    version += 1
    return { value: { isSet: true, version } } as never
  })
}

test('bay_claim takes the first free bay for a session that has none, and records its use', async ($, on) => {
  const w = deadRed(on)
  holdNone(on)
  const text = JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_claim' } as never))
  expect(text).toContain('Took bay red')
  expect(text).toContain('mcp__plugin_browser-bays_bay-1__*')
  expect(w.dials.map(d => d.server)).toEqual(['bay-1'])
  expect(w.files.get(`${w.run}/bay-1.used`)).toBe(String(w.clock.now))
  // A second call keeps the bay it has.
  expect(JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_claim' } as never))).toContain('already has bay red')
  expect(w.dials.length).toBe(1)
})

test('bay_claim takes a named bay, and names the bays when the name is unknown', async ($, on) => {
  const w = deadRed(on)
  holdNone(on)
  expect(JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_claim', name: 'nope' } as never))).toContain('No bay \\"nope\\"')
  expect(JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_claim', name: 'green' } as never))).toContain('Took bay green')
  expect(w.dials.map(d => d.server)).toEqual(['bay-3'])
})

test('bay_info says how long ago each holder last used its browser', async ($, on) => {
  const w = deadRed(on)
  holdNone(on)
  w.files.set(`${w.run}/bay-2.pid`, '702')
  w.alive.set('702', 'npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/bay-2')
  w.files.set(`${w.run}/bay-2.used`, String(w.clock.now - 3 * 3_600_000))
  w.files.set(`${w.run}/bay-4.pid`, '704')
  w.alive.set('704', 'npm exec chrome-devtools-mcp@latest --userDataDir /home/t/.browser-bays/profiles/bay-4')
  const info = JSON.stringify(await $.tool.run({ tool: 'mcp__browser-bays__bay_info' } as never))
  expect(info).toContain('blue: another session · last browser call 3 h ago')
  expect(info).toContain('amber: another session · no browser call recorded')
  expect(info).toContain('Call bay_claim')
})

// The timer that gives an idle bay back runs on its own; checked directly on a
// $ that holds red, last used at `used`, with red's server alive as pid 500.
function idle$(now: number, used: string) {
  const state = new Map<string, unknown>([['assigned', { shape: 'assigned-1', value: RED }]])
  const files = new Map<string, string>([
    ['/home/t/.browser-bays/run/bay-1.pid', '500'],
    ['/home/t/.browser-bays/run/bay-1.used', used],
  ])
  const signals: string[][] = []
  const toasts: string[] = []
  let version = 1
  const out = (stdout = '', exitCode = 0) => ({ stdout, stderr: '', exitCode })
  const $ = {
    state: {
      get: async (e: { key: string }) => ({ value: state.get(e.key), version }),
      set: async (e: { key: string; value?: unknown }, value?: unknown) => {
        state.set(e.key, 'value' in e ? e.value : value)
        version += 1
        return { isSet: true, version }
      },
    },
    clock: { now: async () => now },
    ui: { toast: (t: string) => toasts.push(t), invalidate: () => undefined, status: () => undefined },
    process: {
      run: async (argv: string[]) => {
        if (argv[0] === 'printenv') return out(argv[1] === 'HOME' ? '/home/t\n' : '')
        if (argv[0] === 'kill' && argv[1] === '-0') return out('', files.has('/home/t/.browser-bays/run/bay-1.pid') ? 0 : 1)
        if (argv[0] === 'kill') signals.push(argv)
        if (argv[0] === 'rm') for (const f of argv.slice(2)) files.delete(f)
        return out()
      },
    },
    fs: {
      read: async (path: string) => {
        const t = files.get(path)
        if (t === undefined) throw new Error(`ENOENT ${path}`)
        return t
      },
      write: async (path: string, text: string) => {
        files.set(path, text)
      },
    },
  }
  return { $: $ as never, files, signals, toasts, state }
}

test('a bay idle past releaseMinutes is given back and cleared for other sessions', async () => {
  // The module's last use is this test's start: the session has not called its browser since.
  const busy = idle$(0, '0')
  expect(await releaseCheck(busy.$)).toBe(false)
  const g = idle$(31 * 60_000, '0')
  expect(await releaseCheck(g.$)).toBe(true)
  expect(g.signals).toEqual([['kill', '500']])
  expect(g.files.has('/home/t/.browser-bays/run/bay-1.pid')).toBe(false)
  expect(g.files.has('/home/t/.browser-bays/run/bay-1.used')).toBe(false)
  expect(g.files.get('/home/t/.browser-bays/run/bay-1.brief.json')).toBe('{}')
  const left = g.state.get('assigned') as { value?: unknown } | null
  expect(left === null || left.value === null).toBe(true)
  expect(g.toasts.join('\n')).toContain('gave bay red back after 30 idle minutes')
})
