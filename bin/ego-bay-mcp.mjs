#!/usr/bin/env node
// MCP server for an ego lite bay: the bay is an ego agent space (task space)
// named after the bay, inside the one ego lite that runs ego's agent service.
// ego shows the space as the agent's, with its cursor, action labels and
// hand-off; every bay shares that browser instead of starting its own.
//
// Each tool call runs a script through `ego-browser nodejs`. The space and its
// page labels live in ego; the space is looked up by name on every call,
// so a restarted ego, or a space the user closed, is picked up again.
//
// Usage: ego-bay-mcp.mjs --bay <id> --space <name> --profile <dir> [--ego-profile <profileId>]
// (--profile is the bay's folder; it identifies this server to browser-bays.)
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const MARK = '@@browser-bays@@'

export function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, '')
    if (key) out[key] = argv[i + 1]
  }
  return out
}

export function egoBin(env = process.env) {
  if (env.EGO_BROWSER_BIN) return env.EGO_BROWSER_BIN
  const local = join(homedir(), '.local', 'bin', 'ego-browser')
  return existsSync(local) ? local : 'ego-browser'
}

// The script every call runs: find the bay's space (create it when missing),
// bind `task` and `page`, run the body, print one marked JSON result line.
// The body sits inside a named async function: a script starting `await (`
// reads as a call to a function named await, and fails.
export function wrap({ space, egoProfile, page, body }) {
  return `const __bay = async () => {
  const __out = (v) => console.log(${JSON.stringify(MARK)} + JSON.stringify(v));
  try {
    const __name = ${JSON.stringify(space)};
    const __found = (await listTaskSpaces()).find((s) => s.name === __name);
    if (__found && __found.ownership !== "agent") {
      __out({ ok: false, code: "BAY_USER_CONTROL", spaceId: __found.id, ownership: __found.ownership });
      return;
    }
    const task = __found ? await taskSpace(__found.id) : await taskSpace(__name${egoProfile ? `, { profileId: ${JSON.stringify(egoProfile)} }` : ''});
    const page = task.page(${JSON.stringify(page)});
    const __value = await (async () => {
${body}
    })();
    __out({ ok: true, spaceId: task.spaceId, value: __value === undefined ? null : __value });
  } catch (e) {
    __out({ ok: false, code: e?.code ?? null, message: String(e?.message ?? e) });
  }
};
await __bay();`
}

// ego-browser prints the script's console output on stderr. Splits it into the marked result and everything the script
// printed (console.log in run_script).
export function parseOutput(stdout) {
  let result = null
  const printed = []
  for (const line of stdout.split('\n')) {
    if (line.startsWith(MARK)) {
      try { result = JSON.parse(line.slice(MARK.length)) } catch { printed.push(line) }
    } else if (line.trim() && line.trim() !== 'undefined') {
      printed.push(line)
    }
  }
  return { result, printed: printed.join('\n') }
}

function runEgo(args, input, timeoutMs) {
  return new Promise(resolve => {
    const child = spawn(egoBin(), args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs + 5_000)
    child.stdout.on('data', d => (stdout += d))
    child.stderr.on('data', d => (stderr += d))
    child.on('error', err => {
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: `${stderr}${err.message}` })
    })
    child.on('close', code => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
    child.stdin.end(input)
  })
}

const NOT_CONNECTED = /Failed to connect to ego_cli bootstrap|cannot connect/i

function egoRunning() {
  return new Promise(resolve => {
    const ps = spawn('ps', ['-axo', 'command='])
    let out = ''
    ps.stdout.on('data', d => (out += d))
    ps.on('close', () =>
      resolve(out.split('\n').some(l => l.includes('/MacOS/ego lite') && !l.includes('--type='))),
    )
    ps.on('error', () => resolve(false))
  })
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

export function createBay(opts, run = runEgo) {
  const state = { page: 'p1', launched: false }

  async function exec(body, { timeoutMs = 60_000, page } = {}) {
    const script = wrap({ space: opts.space, egoProfile: opts['ego-profile'], page: page ?? state.page, body })
    // No --session: on ego lite 0.6.4 a --session run prints nothing.
    const args = ['nodejs']
    let res = await run(args, script, timeoutMs)
    // ego lite not running: open it once and wait for its agent service.
    if (NOT_CONNECTED.test(res.stdout + res.stderr) && !state.launched && !(await egoRunning())) {
      state.launched = true
      spawn('open', ['-g', '-a', 'ego lite'], { stdio: 'ignore' }).on('error', () => {})
      for (let i = 0; i < 20 && NOT_CONNECTED.test(res.stdout + res.stderr); i++) {
        await sleep(1_000)
        res = await run(args, script, timeoutMs)
      }
    }
    const { result, printed } = parseOutput(`${res.stdout}\n${res.stderr}`)
    if (result) return { ...result, printed }
    const raw = `${res.stdout}\n${res.stderr}`.trim()
    if (NOT_CONNECTED.test(raw)) {
      return {
        ok: false,
        code: 'BAY_NO_EGO',
        message:
          'Cannot reach ego lite\'s agent service. Open ego lite. If it is open, another ego lite started with its own --user-data-dir (an older bay driver) holds the service: close that one.',
        printed,
      }
    }
    return { ok: false, code: 'BAY_EGO_FAILED', message: raw.slice(0, 4_000) || `ego-browser exited with ${res.code}`, printed }
  }

  return { state, exec, opts }
}

const PAGE = { type: 'string', description: 'Page label (p1, p2, …); defaults to the current page.' }

export const TOOLS = [
  {
    name: 'run_script',
    description:
      'Run an ego-browser script in this bay\'s agent space: the body of an async function with `task` (the bay\'s TaskSpace) and `page` (the current Page) bound. Use the ego-browser skill\'s API (goto, snapshot, click with a label, fill, press, waitForSelector, evaluate, screenshot, cdp…), not Playwright. `return` a JSON value or console.log; output comes back as text.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string' },
        page: PAGE,
        timeout_ms: { type: 'number', description: 'Up to 600000; 60000 by default.' },
      },
      required: ['script'],
    },
  },
  {
    name: 'navigate',
    description: 'Load a URL in the current page (or the given one) and return its semantic snapshot.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' }, page: PAGE }, required: ['url'] },
  },
  {
    name: 'snapshot',
    description: 'Semantic snapshot of the page, with @refs usable as selectors. Viewport by default.',
    inputSchema: { type: 'object', properties: { page: PAGE, full_page: { type: 'boolean' } } },
  },
  {
    name: 'screenshot',
    description: 'PNG screenshot of the page.',
    inputSchema: { type: 'object', properties: { page: PAGE, full_page: { type: 'boolean' } } },
  },
  {
    name: 'click',
    description:
      'Click one element (a snapshot @ref, text=…, loc=role:…, or CSS), with a short label ego shows next to the agent cursor; returns the new snapshot.',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string' }, label: { type: 'string', description: '3–6 words: what the click does.' }, page: PAGE },
      required: ['selector', 'label'],
    },
  },
  {
    name: 'fill',
    description: 'Fill one field with text (clearing it first); returns the new snapshot.',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string' }, value: { type: 'string' }, page: PAGE },
      required: ['selector', 'value'],
    },
  },
  {
    name: 'press',
    description: 'Focus one element and press a key or chord (Enter, Escape, ControlOrMeta+a); returns the new snapshot.',
    inputSchema: {
      type: 'object',
      properties: { selector: { type: 'string' }, key: { type: 'string' }, page: PAGE },
      required: ['selector', 'key'],
    },
  },
  {
    name: 'pages',
    description: 'List the tabs in this bay\'s space: label, url, title, which is active, which is current here.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'new_page',
    description: 'Open another page in the bay\'s space (optionally at a URL) and make it current.',
    inputSchema: { type: 'object', properties: { url: { type: 'string' } } },
  },
  {
    name: 'select_page',
    description: 'Make a page (p1, p2, …) the current one for the other tools.',
    inputSchema: { type: 'object', properties: { page: { type: 'string' } }, required: ['page'] },
  },
  {
    name: 'close_page',
    description: 'Close a page the agent opened; the current page becomes p1.',
    inputSchema: { type: 'object', properties: { page: PAGE } },
  },
  {
    name: 'hand_off',
    description:
      'Give the bay\'s space to the user for a step only they can do (login, 2FA, CAPTCHA, a browser prompt). Stop and tell them what to do; call take_back after they confirm.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'take_back',
    description: 'Resume the bay\'s space after the user handed it back. Only after the user says they are done.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'focus',
    description: 'Bring ego lite to the front on this bay\'s space.',
    inputSchema: { type: 'object', properties: {} },
  },
]

const text = t => ({ content: [{ type: 'text', text: t }] })
const fail = t => ({ content: [{ type: 'text', text: t }], isError: true })

function present(r, fallback) {
  if (!r.ok) {
    if (r.code === 'BAY_USER_CONTROL') {
      return fail(
        `The user has control of this bay's space (ownership: ${r.ownership}). Stop and wait; call take_back only after the user says they are done.`,
      )
    }
    return fail([r.code, r.message, r.printed].filter(Boolean).join(': '))
  }
  const v = r.value
  const body = typeof v === 'string' ? v : v === null ? '' : JSON.stringify(v, null, 2)
  return text([r.printed, body].filter(Boolean).join('\n') || fallback || 'done')
}

export async function callTool(bay, name, a = {}) {
  const page = a.page ?? undefined
  const snap = 'return await page.snapshot();'
  switch (name) {
    case 'run_script':
      return present(await bay.exec(a.script, { page, timeoutMs: Math.min(Number(a.timeout_ms) || 60_000, 600_000) }))
    case 'navigate':
      return present(await bay.exec(`await page.goto(${JSON.stringify(a.url)});\n${snap}`, { page }))
    case 'snapshot':
      return present(await bay.exec(`return await page.snapshot(${a.full_page ? '{ scope: "full_page" }' : ''});`, { page }))
    case 'screenshot': {
      const path = join(tmpdir(), `browser-bays-${bay.opts.bay}-${Date.now()}.png`)
      const r = await bay.exec(`return await page.screenshot({ path: ${JSON.stringify(path)}, fullPage: ${Boolean(a.full_page)} });`, { page })
      if (!r.ok) return present(r)
      const file = typeof r.value === 'string' ? r.value : path
      try {
        const data = readFileSync(file).toString('base64')
        rmSync(file, { force: true })
        return { content: [{ type: 'image', data, mimeType: 'image/png' }] }
      } catch {
        return text(`Screenshot saved to ${file}`)
      }
    }
    case 'click':
      return present(await bay.exec(`await page.click(${JSON.stringify(a.selector)}, { label: ${JSON.stringify(a.label ?? 'click')} });\n${snap}`, { page }))
    case 'fill':
      return present(await bay.exec(`await page.fill(${JSON.stringify(a.selector)}, ${JSON.stringify(a.value ?? '')}, { clearFirst: true });\n${snap}`, { page }))
    case 'press':
      return present(await bay.exec(`await page.press(${JSON.stringify(a.selector)}, ${JSON.stringify(a.key)});\n${snap}`, { page }))
    case 'pages': {
      const r = await bay.exec(
        'return (await task.tabs()).map((t) => ({ page: t.label ?? null, url: t.url, title: t.title, active: t.active, openedBy: t.openedBy }));',
      )
      if (r.ok && Array.isArray(r.value)) r.value = r.value.map(t => ({ ...t, current: t.page === bay.state.page }))
      return present(r)
    }
    case 'new_page': {
      const r = await bay.exec(
        `const p = await task.newPage();${a.url ? `\nawait p.goto(${JSON.stringify(a.url)});` : ''}\nreturn p.label;`,
      )
      if (r.ok && typeof r.value === 'string') bay.state.page = r.value
      return present(r)
    }
    case 'select_page': {
      const r = await bay.exec('return (await task.pages()).map((p) => p.label);')
      if (!r.ok) return present(r)
      if (!r.value.includes(a.page)) return fail(`No page ${a.page} in this bay's space; pages: ${r.value.join(', ')}`)
      bay.state.page = a.page
      return text(`Current page: ${a.page}`)
    }
    case 'close_page': {
      const r = await bay.exec('await page.close(); return page.label;', { page })
      if (r.ok && (page ?? bay.state.page) === bay.state.page) bay.state.page = 'p1'
      return present(r)
    }
    case 'hand_off':
      return present(await bay.exec('await task.handOff(); return "Handed to the user. Tell them what to do, then wait.";'))
    case 'take_back':
      return bay.exec.raw()
    case 'focus': {
      const r = await bay.exec(
        'await task.cdp("Target.activateTarget", { targetId: page.targetId }); return "focused";',
      )
      spawn('open', ['-a', 'ego lite'], { stdio: 'ignore' }).on('error', () => {})
      return present(r, 'focused')
    }
    default:
      return fail(`Unknown tool ${name}`)
  }
}

// take_back needs takeOverTaskSpace, which the normal lookup refuses to reach.
function attachRaw(bay, run = runEgo) {
  bay.exec.raw = async () => {
    const script = `const __bay = async () => {
  const __out = (v) => console.log(${JSON.stringify(MARK)} + JSON.stringify(v));
  try {
    const s = (await listTaskSpaces()).find((x) => x.name === ${JSON.stringify(bay.opts.space)});
    if (!s) { __out({ ok: true, value: "No space to take back; the next call opens a new one." }); return; }
    const task = await takeOverTaskSpace(s.id);
    __out({ ok: true, value: "Back in control of space " + task.spaceId });
  } catch (e) { __out({ ok: false, code: e?.code ?? null, message: String(e?.message ?? e) }); }
};
await __bay();`
    const res = await run(['nodejs'], script, 30_000)
    const { result, printed } = parseOutput(`${res.stdout}\n${res.stderr}`)
    return present(result ? { ...result, printed } : { ok: false, code: 'BAY_EGO_FAILED', message: `${res.stdout}${res.stderr}`.slice(0, 2_000) })
  }
  return bay
}

// Closes the bay's space when the session lets the bay go (its tabs with it;
// tabs the user opened there are kept by ego).
async function finish(bay, run = runEgo) {
  const script = `const __bay = async () => {
  const s = (await listTaskSpaces()).find((x) => x.name === ${JSON.stringify(bay.opts.space)});
  if (s && s.ownership === "agent") await (await taskSpace(s.id)).finish({ keep: [] });
};
await __bay();`
  await Promise.race([run(['nodejs'], script, 10_000), sleep(12_000)])
}

export function serve(bay, { input = process.stdin, output = process.stdout, run = runEgo } = {}) {
  attachRaw(bay, run)
  const send = msg => output.write(JSON.stringify(msg) + '\n')
  let queue = Promise.resolve()
  const rl = createInterface({ input })
  rl.on('line', line => {
    let msg
    try { msg = JSON.parse(line) } catch { return }
    if (msg.id === undefined) return // notifications
    const reply = result => send({ jsonrpc: '2.0', id: msg.id, result })
    if (msg.method === 'initialize') {
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: `browser-bays-ego-${bay.opts.bay}`, version: '0.1.0' },
        instructions: `This bay is the ego lite agent space "${bay.opts.space}". ego shows the agent's cursor and each click's label, so give click a short, honest label. For anything past the simple tools, use run_script with the ego-browser skill's API.`,
      })
    }
    if (msg.method === 'ping') return reply({})
    if (msg.method === 'tools/list') return reply({ tools: TOOLS })
    if (msg.method === 'tools/call') {
      queue = queue.then(async () => {
        try {
          reply(await callTool(bay, msg.params?.name, msg.params?.arguments ?? {}))
        } catch (err) {
          reply(fail(String(err?.message ?? err)))
        }
      })
      return
    }
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } })
  })
  return rl
}

const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href
if (isMain) {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.bay || !opts.space) {
    console.error('usage: ego-bay-mcp.mjs --bay <id> --space <name> --profile <dir> [--ego-profile <id>]')
    process.exit(64)
  }
  const bay = createBay(opts)
  const rl = serve(bay)
  let closing = false
  const close = async () => {
    if (closing) return
    closing = true
    await finish(bay)
    process.exit(0)
  }
  rl.on('close', close)
  process.on('SIGTERM', close)
  process.on('SIGINT', close)
}
