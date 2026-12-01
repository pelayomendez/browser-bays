import type { On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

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
