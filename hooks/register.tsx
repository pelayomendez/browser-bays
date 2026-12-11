import { atom, read, update } from 'claude-code'
import type { EngineInterface as Dollar, Register } from 'claude-code'

import type { Assigned, Bay, BayRow, Brief, Driver, RuleState } from '../types'

// One coloured, persistent chrome-devtools-mcp browser ("bay") per session.
// The manifest declares the bay servers; every one is held back at session
// start, and the session connects only the bay it is assigned. A bay is held
// while its server process lives (~/.browser-bays/run/<bay>.pid), so a bay
// frees itself when its session ends.

const PLUGIN = 'browser-bays'
const PANE = 'browser-bays'

const assigned = atom({ plugin: 'browser-bays', key: 'assigned' } as const, null, { shape: 'assigned-1' })
const rows = atom({ plugin: 'browser-bays', key: 'rows' } as const, [])
const note = atom({ plugin: 'browser-bays', key: 'note' } as const, null)
const brief = atom({ plugin: 'browser-bays', key: 'brief' } as const, {})
const briefSent = atom({ plugin: 'browser-bays', key: 'briefSent' } as const, null)
const retired = atom({ plugin: 'browser-bays', key: 'retired' } as const, [])
const freeing = atom({ plugin: 'browser-bays', key: 'freeing' } as const, null)
const down = atom({ plugin: 'browser-bays', key: 'down' } as const, null)

const DEFAULT_BAYS: Bay[] = [
  { id: 'bay-1', name: 'red', color: '#E5484D', emoji: '🔴', headless: false },
  { id: 'bay-2', name: 'blue', color: '#0090FF', emoji: '🔵', headless: false },
  { id: 'bay-3', name: 'green', color: '#30A46C', emoji: '🟢', headless: false },
  { id: 'bay-4', name: 'amber', color: '#FFB224', emoji: '🟠', headless: false },
  { id: 'bay-5', name: 'violet', color: '#8E4EC6', emoji: '🟣', headless: false },
  { id: 'bay-6', name: 'pink', color: '#D6409F', emoji: '🩷', headless: false },
  { id: 'bay-7', name: 'cyan', color: '#00A2C7', emoji: '🩵', headless: false },
  { id: 'bay-8', name: 'brown', color: '#AD7F58', emoji: '🟤', headless: false },
]

// Mirrors server/prepare.mjs, which launches the driver.
const DEFAULT_DRIVERS: Record<string, Driver> = {
  'chrome-devtools': { label: 'Chrome (chrome-devtools-mcp)', command: 'npx', process: '--user-data-dir={profile}' },
  'ego-lite': { label: 'ego lite (agent spaces)', command: 'node', shared: true },
  'firefox-devtools': { label: 'Firefox (firefox-devtools-mcp)', command: 'npx', process: '{profile}' },
}

type Config = {
  bays: Bay[]
  holdServers: string[]
  autoAssign: boolean
  drivers: Record<string, Driver>
  /** Minutes without a browser call before the bay's browser is closed; 0 keeps it open. */
  idleMinutes: number
  /** start: a new interactive session takes a bay at once; demand: only when an agent calls bay_claim. */
  claimOn: 'start' | 'demand'
  /** Minutes without a browser call before the session gives its bay back; 0 keeps it. */
  releaseMinutes: number
}

let homeDir: string | null = null

// When this session last used its bay's browser (a reload starts it afresh).
let lastUse = 0

// When this session last wrote run/<bay>.used, so a busy turn writes it at most twice a minute.
let usedWritten = 0

// Records a browser call: this session's clock, and run/<bay>.used, which every
// session's /bays and bay_info read to show how long a holder has been idle.
async function touch($: Dollar, force = false) {
  lastUse = await $.clock.now()
  if (!force && lastUse - usedWritten < 30_000) return
  const mine = await read($, assigned)
  if (!mine) return
  usedWritten = lastUse
  const run = `${await home($)}/run`
  await $.process.run(['mkdir', '-p', run])
  await $.fs.write(`${run}/${mine.id}.used`, String(lastUse))
}

async function usedAt($: Dollar, bay: Bay): Promise<number | undefined> {
  try {
    const raw = await $.fs.read(`${await home($)}/run/${bay.id}.used`)
    const n = Number((typeof raw === 'string' ? raw : '').trim())
    return Number.isFinite(n) && n > 0 ? n : undefined
  } catch {
    return undefined
  }
}

function ago(ms: number): string {
  const m = Math.floor(ms / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  return h < 48 ? `${h} h ago` : `${Math.floor(h / 24)} days ago`
}

// Gives the bay back after releaseMinutes without a browser call, so a session
// left open holds no bay. bay_claim takes one again; the session's description
// (bay_describe) is kept and goes with it.
export async function releaseCheck($: Dollar): Promise<boolean> {
  const mine = await read($, assigned)
  if (!mine) return false
  const { releaseMinutes } = await config($)
  if (!releaseMinutes || releaseMinutes <= 0) return false
  if ((await $.clock.now()) - lastUse < releaseMinutes * 60_000) return false
  await giveBack($, mine)
  const why = `gave bay ${mine.name} back after ${releaseMinutes} idle minutes`
  await update($, note, () => why)
  $.ui.toast(`browser-bays: ${why}; an agent takes one again with bay_claim.`)
  await showStatus($)
  return true
}

// Gives this session's bay back: its server stops, its tools are hidden, and
// its claim, description and last use are cleared so another session finds it free.
async function giveBack($: Dollar, mine: Assigned) {
  await release($, mine)
  const run = `${await home($)}/run`
  await $.process.run(['rm', '-f', `${run}/${mine.id}.pid`, `${run}/${mine.id}.used`])
  await $.fs.write(`${run}/${mine.id}.brief.json`, '{}')
  await update($, assigned, () => null)
  await update($, briefSent, () => null)
  await setDown($, null)
}

// Closes the bay's browser after idleMinutes without a browser call, so an idle
// bay holds no memory. The driver relaunches it, login kept, on the next call.
async function idleCheck($: Dollar) {
  if (await releaseCheck($)) return
  const mine = await read($, assigned)
  if (!mine) return
  const { idleMinutes } = await config($)
  if (!idleMinutes || idleMinutes <= 0) return
  if ((await $.clock.now()) - lastUse < idleMinutes * 60_000) return
  const pid = await chromePid($, mine)
  if (!pid) return
  await $.process.run(['kill', pid])
  $.ui.toast(`Bay ${mine.name}: browser closed after ${idleMinutes} idle minutes; it reopens on the next browser call.`)
}

async function home($: Dollar): Promise<string> {
  if (homeDir) return homeDir
  const { stdout } = await $.process.run(['printenv', 'BROWSER_BAYS_HOME'])
  if (stdout.trim()) return (homeDir = stdout.trim())
  const h = await $.process.run(['printenv', 'HOME'])
  return (homeDir = `${h.stdout.trim()}/.browser-bays`)
}

async function config($: Dollar): Promise<Config> {
  try {
    const raw = await $.fs.read(`${await home($)}/config.json`)
    const parsed = JSON.parse(typeof raw === 'string' ? raw : String((raw as { text?: string }).text ?? '{}'))
    return {
      bays: Array.isArray(parsed.bays) && parsed.bays.length ? parsed.bays : DEFAULT_BAYS,
      holdServers: Array.isArray(parsed.holdServers) ? parsed.holdServers : [],
      autoAssign: parsed.autoAssign !== false,
      drivers: withoutStaleEgo({ ...DEFAULT_DRIVERS, ...(parsed.drivers ?? {}) }),
      idleMinutes: typeof parsed.idleMinutes === 'number' ? parsed.idleMinutes : 10,
      claimOn: parsed.claimOn === 'start' ? 'start' : 'demand',
      releaseMinutes: typeof parsed.releaseMinutes === 'number' ? parsed.releaseMinutes : 30,
    }
  } catch {
    return { bays: DEFAULT_BAYS, holdServers: [], autoAssign: true, drivers: DEFAULT_DRIVERS, idleMinutes: 10, claimOn: 'demand', releaseMinutes: 30 }
  }
}

async function holderPid($: Dollar, bay: Bay): Promise<string | undefined> {
  try {
    const raw = await $.fs.read(`${await home($)}/run/${bay.id}.pid`)
    const pid = (typeof raw === 'string' ? raw : String((raw as { text?: string }).text ?? '')).trim()
    if (!/^\d+$/.test(pid)) return undefined
    const { exitCode } = await $.process.run(['kill', '-0', pid])
    return exitCode === 0 ? pid : undefined
  } catch {
    return undefined
  }
}

function driverOf(bay: Bay): string {
  return bay.driver ?? 'chrome-devtools'
}

// An ego-lite driver written by an earlier version (ego under
// chrome-devtools-mcp) gives way to the agent-space one; server/prepare.mjs too.
function withoutStaleEgo(drivers: Record<string, Driver>): Record<string, Driver> {
  const ego = drivers['ego-lite']
  if (ego && !ego.shared && String(ego.args ?? '').includes('chrome-devtools-mcp')) {
    const fresh = DEFAULT_DRIVERS['ego-lite']
    if (fresh) return { ...drivers, 'ego-lite': fresh }
  }
  return drivers
}

function isShared(drivers: Record<string, Driver>, bay: Bay): boolean {
  if (driverOf(bay) === 'ego-lite') return true
  return Boolean(drivers[driverOf(bay)]?.shared)
}

async function profileOf($: Dollar, bay: Bay): Promise<string> {
  const d = driverOf(bay)
  return d === 'chrome-devtools' ? `${await home($)}/profiles/${bay.id}` : `${await home($)}/profiles/${bay.id}-${d}`
}

// The browser's main process for a bay (Chrome helpers carry --type=; the
// driver's own server process is left out).
async function chromePid($: Dollar, bay: Bay): Promise<string | undefined> {
  const { drivers } = await config($)
  // A shared browser (ego lite) is not the bay's: never closed or raised by PID.
  if (isShared(drivers, bay)) return undefined
  const profile = await profileOf($, bay)
  const needle = (drivers[driverOf(bay)]?.process ?? '{profile}').replaceAll('{profile}', profile)
  const { stdout } = await $.process.run(['ps', '-axo', 'pid=,command='])
  const line = stdout
    .split('\n')
    .find(l => l.includes(needle) && !l.includes('--type=') && !l.includes('mcp'))
  return line?.trim().split(/\s+/)[0]
}

async function refreshRows($: Dollar) {
  const { bays } = await config($)
  const mine = await read($, assigned)
  const settings = await loadSettings($)
  const list: BayRow[] = []
  for (const bay of bays) {
    const pid = await holderPid($, bay)
    const state = mine?.id === bay.id ? 'mine' : pid ? 'taken' : 'free'
    const isDown = mine?.id === bay.id ? (await serverState($, mine)).state !== 'up' : undefined
    if (mine?.id === bay.id) await setDown($, isDown ? bay.id : null)
    list.push({
      ...bay,
      state,
      isDown,
      brief: state === 'taken' ? await sharedBrief($, bay) : undefined,
      holderPid: pid,
      usedAt: state === 'free' ? undefined : await usedAt($, bay),
      isChromeRunning: Boolean(await chromePid($, bay)),
      ruleState: bayRuleState(settings, bay),
    })
  }
  await update($, rows, () => list)
}

// The band above the prompt shows the bay; the status line stays free.
async function showStatus($: Dollar) {
  $.ui.status(undefined)
  $.ui.invalidate('ui.render')
}

// The launcher only claims a bay this mod asked for: a dial nobody asked for
// (a plugin reload) finds no fresh .want file and exits without claiming.
async function want($: Dollar, bay: Bay) {
  const run = `${await home($)}/run`
  await $.process.run(['mkdir', '-p', run])
  await $.fs.write(`${run}/${bay.id}.want`, String(Date.now()))
}

async function take($: Dollar, bay: Bay): Promise<string | null> {
  if (await holderPid($, bay)) return `bay ${bay.name} is held by another session`
  await want($, bay)
  const res = await $.mcp.connect(bay.id)
  if (!res.isConnected) return `bay ${bay.name}: ${res.message}`
  const old = await read($, assigned)
  const h = await holderOf($, bay)
  await update($, assigned, () => ({ ...bay, server: res.server, pid: h.isAlive && h.isServer ? h.pid : undefined }))
  await setDown($, null)
  await update($, retired, list => list.filter(id => id !== bay.id))
  await update($, briefSent, () => null)
  if (old && old.id !== bay.id) await release($, old)
  await writeSharedBrief($)
  await update($, note, () => null)
  await touch($, true)
  return null
}

// Gives a bay back: hides its tools from this session and stops its server
// (by the PID its launcher recorded), which closes its Chrome.
async function release($: Dollar, bay: Bay) {
  await update($, retired, list => (list.includes(bay.id) ? list : [...list, bay.id]))
  $.ui.invalidate('tool.list')
  const pid = await holderPid($, bay)
  if (pid) await $.process.run(['kill', pid])
}

type Holder = {
  /** The PID the bay's launcher recorded, live or not. */
  pid?: string
  isAlive: boolean
  /** The live PID is still this bay's server (its command line names the bay's profile). */
  isServer: boolean
  brief?: Brief
}

// Whether a command line is this bay's server: the driver started on the
// bay's own profile, or its launcher still preparing it. The profile must end
// at a word boundary, so bay-1 never matches bay-1-firefox-devtools or bay-10.
function isServerOf(command: string, bay: Bay, profile: string): boolean {
  const at = (needle: string) => {
    const i = command.indexOf(needle)
    return i >= 0 && /^(\s|$)/.test(command.slice(i + needle.length))
  }
  if (at(`/bay-server ${bay.id}`)) return true
  return driverOf(bay) === 'chrome-devtools' ? at(`--userDataDir ${profile}`) || at(`--userDataDir=${profile}`) : at(profile)
}

async function holderOf($: Dollar, bay: Bay): Promise<Holder> {
  const brief = await sharedBrief($, bay)
  let pid: string | undefined
  try {
    const raw = await $.fs.read(`${await home($)}/run/${bay.id}.pid`)
    pid = (typeof raw === 'string' ? raw : '').trim()
  } catch {
    pid = undefined
  }
  if (!pid || !/^\d+$/.test(pid)) return { isAlive: false, isServer: false, brief }
  const ps = await $.process.run(['ps', '-o', 'command=', '-p', pid])
  const command = ps.stdout.trim()
  if (ps.exitCode !== 0 || !command) return { pid, isAlive: false, isServer: false, brief }
  return { pid, isAlive: true, isServer: isServerOf(command, bay, await profileOf($, bay)), brief }
}

async function setDown($: Dollar, id: string | null) {
  if ((await read($, down)) === id) return
  await update($, down, () => id)
  $.ui.invalidate('ui.render')
}

// This session's bay server: up while the recorded PID lives and is still the
// bay's server; taken when a live server there is another session's (it took
// the bay after this session's server stopped); down otherwise.
async function serverState($: Dollar, mine: Assigned): Promise<{ state: 'up' | 'down' | 'taken'; pid?: string }> {
  const h = await holderOf($, mine)
  if (!h.pid || !h.isAlive || !h.isServer) return { state: 'down', pid: h.pid }
  if (mine.pid && h.pid !== mine.pid) return { state: 'taken', pid: h.pid }
  // A reconnect through /mcp starts a new server: adopt its PID.
  if (!mine.pid) await update($, assigned, a => (a && a.id === mine.id ? { ...a, pid: h.pid } : a))
  return { state: 'up', pid: h.pid }
}

// Dials this session's bay again, the way take does. Null when its server runs.
async function restart($: Dollar, mine: Assigned): Promise<string | null> {
  await want($, mine)
  let res: Awaited<ReturnType<Dollar['mcp']['connect']>>
  try {
    res = await $.mcp.connect(mine.id)
  } catch (err) {
    return failed('reconnecting', err).slice(`${PLUGIN}: `.length)
  }
  if (!res.isConnected) return res.message
  const h = await holderOf($, mine)
  if (!h.pid || !h.isAlive || !h.isServer) return 'the session still lists the old connection, and no server is running for the bay'
  const server = res.server
  await update($, assigned, a => (a && a.id === mine.id ? { ...a, server, pid: h.pid } : a))
  await writeSharedBrief($)
  $.ui.invalidate('tool.list')
  return null
}

// Checks this session's bay server and restarts it when it stopped. `text`
// says what happened when there is something to say.
async function ensureUp($: Dollar, mine: Assigned): Promise<{ isUp: boolean; text?: string }> {
  const s = await serverState($, mine)
  if (s.state === 'up') {
    await setDown($, null)
    return { isUp: true }
  }
  if (s.state === 'taken') {
    // The bay is no longer this session's: hide its tools without touching the
    // other session's server, and move to the first free bay if there is one.
    await update($, retired, list => (list.includes(mine.id) ? list : [...list, mine.id]))
    await update($, assigned, () => null)
    await setDown($, null)
    $.ui.invalidate('tool.list')
    const lost = `Another session took bay ${mine.name} (pid ${s.pid}) while this session's server was stopped`
    const why = await assignFirstFree($)
    const now = await read($, assigned)
    if (!why && now) return { isUp: true, text: `${lost}; moved to bay ${now.name}.` }
    return { isUp: false, text: `${lost}, and every bay is held by another session: this session has no bay. /bays shows who holds each.` }
  }
  const why = await restart($, mine)
  if (!why) {
    await setDown($, null)
    await update($, note, () => null)
    return { isUp: true, text: `Bay ${mine.name}'s server had stopped; restarted it.` }
  }
  await setDown($, mine.id)
  return {
    isUp: false,
    text: `Bay ${mine.name} is down: its server stopped and restarting it failed (${why}). To recover, reconnect plugin:${PLUGIN}:${mine.id} in /mcp, or take another bay with /bay <name> (see /bays).`,
  }
}

// Every minute: notices a bay server that stopped and restarts it once; a bay
// already known down is only watched for coming back (a /mcp reconnect).
async function healthTick($: Dollar) {
  const mine = await read($, assigned)
  if (!mine) return
  if ((await read($, down)) === mine.id) {
    if ((await serverState($, mine)).state !== 'up') return
    await setDown($, null)
    $.ui.toast(`Bay ${mine.name}'s server is running again.`)
    return
  }
  const r = await ensureUp($, mine)
  if (r.text) $.ui.toast(r.text)
}

function holderText(bay: Bay, h: Holder): string {
  const who = !h.pid
    ? 'no server recorded'
    : !h.isAlive
      ? `server pid ${h.pid}, already exited`
      : h.isServer
        ? `held by pid ${h.pid}, its browser server`
        : `pid ${h.pid} is running, but it is no longer this bay's server`
  const b = h.brief ?? {}
  const what = [b.app && `app: ${b.app}`, b.url && `url: ${b.url}`, b.port && `port ${b.port}`, b.notes && `notes: ${b.notes}`].filter(Boolean).join(' · ')
  return `Bay ${bay.name}: ${who}${what ? ` · ${what}` : ''}`
}

// Frees a bay another session left behind (dead or idle): stops its server by
// the recorded PID, but only while that PID is still the bay's own server, then
// clears the claim (run/<bay>.pid) and the description (run/<bay>.brief.json),
// so any session can take it.
async function freeBay($: Dollar, bay: Bay): Promise<string> {
  const h = await holderOf($, bay)
  let did: string
  if (h.pid && h.isAlive && h.isServer) {
    const { exitCode, stderr } = await $.process.run(['kill', '-TERM', h.pid])
    if (exitCode !== 0) return `Could not stop bay ${bay.name}'s server (pid ${h.pid}): ${stderr.trim() || `kill exited ${exitCode}`}. Nothing was cleared.`
    did = `stopped its server (pid ${h.pid})`
  } else if (h.pid && h.isAlive) {
    did = `left pid ${h.pid} alone, as it is no longer this bay's server`
  } else if (h.pid) {
    did = `its server (pid ${h.pid}) had already exited`
  } else {
    did = 'no server was recorded'
  }
  const run = `${await home($)}/run`
  await $.process.run(['rm', '-f', `${run}/${bay.id}.pid`])
  await $.fs.write(`${run}/${bay.id}.brief.json`, '{}')
  const mine = await read($, assigned)
  if (mine?.id === bay.id) {
    await update($, assigned, () => null)
    await update($, retired, list => (list.includes(bay.id) ? list : [...list, bay.id]))
    await update($, brief, () => ({}))
    await update($, briefSent, () => null)
    $.ui.invalidate('tool.list')
  }
  await update($, freeing, () => null)
  await refreshRows($)
  await showStatus($)
  return `Bay ${bay.name} freed: ${did}. Any session can take it now (/bay ${bay.name}).`
}

// /bay free [name] [--yes] [--own]: shows the holder first and frees only on
// --yes; this session's own bay needs --own as well.
async function freeCommand($: Dollar, words: string[]): Promise<string> {
  const flags = new Set(words.filter(w => w.startsWith('--')))
  const name = words.find(w => !w.startsWith('--'))
  const mine = await read($, assigned)
  const { bays } = await config($)
  const bay = name ? bays.find(b => b.name.toLowerCase() === name.toLowerCase() || b.id === name) : mine ?? undefined
  if (!bay) return name ? `No bay "${name}". Bays: ${bays.map(b => b.name).join(', ')}.` : 'Name the bay to free: /bay free <name> (see /bays).'
  if (mine?.id === bay.id && !flags.has('--own')) {
    return `Bay ${bay.name} is this session's own bay. To give it up and free it: /bay free ${bay.name} --own --yes`
  }
  const h = await holderOf($, bay)
  if (!flags.has('--yes')) {
    const effect = h.isAlive && h.isServer ? 'Freeing stops that server and its browser; the session holding it loses the bay.' : 'Freeing clears its claim and description.'
    return `${holderText(bay, h)}\n${effect} To free it: /bay free ${bay.name}${mine?.id === bay.id ? ' --own' : ''} --yes`
  }
  return `${holderText(bay, h)}\n${await freeBay($, bay)}`
}

async function rawConfig($: Dollar): Promise<Record<string, unknown>> {
  try {
    const raw = await $.fs.read(`${await home($)}/config.json`)
    return JSON.parse(typeof raw === 'string' ? raw : '{}')
  } catch {
    return {}
  }
}

// Writes fields of one bay into config.json (its persistent defaults).
async function saveBay($: Dollar, id: string, patch: Partial<Bay>) {
  const conf = await rawConfig($)
  const bays: Bay[] = Array.isArray(conf.bays) && conf.bays.length ? (conf.bays as Bay[]) : DEFAULT_BAYS
  conf.bays = bays.map(b => (b.id === id ? { ...b, ...patch } : b))
  await $.process.run(['mkdir', '-p', await home($)])
  await $.fs.write(`${await home($)}/config.json`, JSON.stringify(conf, null, 2) + '\n')
  const mine = await read($, assigned)
  if (mine?.id === id) await update($, assigned, a => (a ? { ...a, ...patch } : a))
}

// The session's description of its bay, shared with other sessions through
// run/<bay>.brief.json so /bays everywhere shows what each bay is used for.
async function setBrief($: Dollar, patch: Brief) {
  const next_ = { ...(await read($, brief)) }
  for (const [k, v] of Object.entries(patch) as [keyof Brief, string | undefined][]) {
    if (v === undefined) continue
    if (v === '') delete next_[k]
    else next_[k] = v
  }
  await update($, brief, () => next_)
  await update($, briefSent, () => null)
  await writeSharedBrief($)
}

async function writeSharedBrief($: Dollar) {
  const mine = await effective($)
  if (!mine) return
  const run = `${await home($)}/run`
  await $.process.run(['mkdir', '-p', run])
  const { app, url, port, notes } = mine
  await $.fs.write(`${run}/${mine.id}.brief.json`, JSON.stringify({ app, url, port, notes }))
}

async function sharedBrief($: Dollar, bay: Bay): Promise<Brief | undefined> {
  try {
    const raw = await $.fs.read(`${await home($)}/run/${bay.id}.brief.json`)
    return JSON.parse(typeof raw === 'string' ? raw : '{}')
  } catch {
    return undefined
  }
}

function summary(b: Brief): string {
  return [b.app, b.url, b.port ? `port ${b.port}` : undefined].filter(Boolean).join(' · ')
}

// What this session's browser is for: the session's brief over the bay's own.
async function effective($: Dollar): Promise<(Assigned & Brief) | null> {
  const mine = await read($, assigned)
  if (!mine) return null
  const b = await read($, brief)
  return { ...mine, app: b.app ?? mine.app, url: b.url ?? mine.url, port: b.port ?? mine.port, notes: b.notes ?? mine.notes }
}

function toolPrefix(server: string) {
  return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__`
}

// Auto mode: settings allow rules resolve before the classifier, and subagents
// are judged against the main session's rules, so a bay whose edits should run
// unattended needs one rule in the user's settings. Plugins may only read
// settings (through $.settings.read), never write them, so the plugin shows the
// rule and the person adds it with /permissions.
function allowRule(bay: Bay): string {
  return `${toolPrefix(`plugin:${PLUGIN}:${bay.id}`)}*`
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

// The user's settings as the engine loaded them ({} when there is no file), or
// null when they cannot be read or are not a settings object.
async function loadSettings($: Dollar): Promise<Json | null> {
  try {
    const parsed: unknown = await $.settings.read({ source: 'user' })
    if (!isObject(parsed)) return null
    if (parsed.permissions !== undefined && !isObject(parsed.permissions)) return null
    return parsed
  } catch {
    return null
  }
}

function rules(settings: Json | null, list: 'allow' | 'ask' | 'deny'): string[] {
  const perms = settings && isObject(settings.permissions) ? settings.permissions : {}
  const v = perms[list]
  return Array.isArray(v) ? v.filter((r): r is string => typeof r === 'string') : []
}

// What the user settings say about a bay's tools. Project, local and managed
// settings are not read, so this speaks for the user settings only.
function bayRuleState(settings: Json | null, bay: Bay): RuleState {
  if (!settings) return 'unreadable'
  const rule = allowRule(bay)
  const server = rule.replace(/__\*$/, '')
  const hits = (r: string) => r === rule || r === server || r === 'mcp__*' || r === '*'
  if (rules(settings, 'deny').some(hits) || rules(settings, 'ask').some(hits)) return 'held'
  return rules(settings, 'allow').some(r => r === rule || r === server) ? 'allowed' : 'none'
}

// Never writes settings: it names the rule for the person to add.
async function allowBay($: Dollar, bay: Bay): Promise<string> {
  const rule = allowRule(bay)
  const state = bayRuleState(await loadSettings($), bay)
  if (state === 'allowed') return `Bay ${bay.name} is already allowed in your user settings.`
  if (state === 'held') return `A deny or ask rule in your user settings covers bay ${bay.name}; an allow rule would not change that. Edit it yourself if you want the bay allowed.`
  const lead = state === 'unreadable' ? 'Could not read your user settings. ' : ''
  return `${lead}To let sessions drive bay ${bay.name} without auto-mode review, add "${rule}" to permissions.allow in your user settings with /permissions.`
}

const RULE_WORDS: Record<RuleState, string> = {
  allowed: 'allowed',
  none: 'no rule',
  held: 'deny/ask rule',
  unreadable: 'unreadable',
}

async function allowText($: Dollar): Promise<string> {
  const { bays } = await config($)
  const settings = await loadSettings($)
  const out = ['Under auto mode, clicks and key presses in a bay need an allow rule. Your user settings:']
  for (const bay of bays) out.push(`  ${bay.emoji} ${bay.name.padEnd(6)} ${RULE_WORDS[bayRuleState(settings, bay)].padEnd(13)} ${allowRule(bay)}`)
  out.push('Add a bay\'s rule to permissions.allow with /permissions (Allow on a bay in /bays shows it). Bays are shared: a rule covers every session that takes that bay. Rules in project or managed settings are not shown here.')
  return out.join('\n')
}

function describe(bay: Assigned & Brief): string {
  const lines = [
    `Browser bay: this session's controlled browser is bay "${bay.name}" ${bay.emoji}, driver ${driverOf(bay)}, ${bay.headless ? 'headless (no window)' : 'visible'}.`,
    `Use only its tools (${toolPrefix(bay.server)}*); its profile persists, so logins stay.`,
  ]
  if (bay.app) lines.push(`App under test: ${bay.app}.`)
  if (bay.url) lines.push(`Target URL: ${bay.url} (navigate there for UI checks unless told otherwise).`)
  if (bay.port) lines.push(`Dev server port reserved for this bay: ${bay.port}.`)
  if (bay.notes) lines.push(`Notes: ${bay.notes}`)
  lines.push('Record what you use the bay for (app, url, port, notes) with the browser-bays bay_describe tool; bay_info shows every bay and the ports other sessions use.')
  return lines.join('\n')
}

async function assignFirstFree($: Dollar) {
  const { bays } = await config($)
  for (const bay of bays) {
    const why = await take($, bay)
    if (!why) return null
  }
  return 'every bay is held by another session'
}

async function focus($: Dollar): Promise<string> {
  await touch($)
  const mine = await read($, assigned)
  if (!mine) return 'This session has no bay.'
  const health = await ensureUp($, mine)
  if (!health.isUp) return health.text ?? `Bay ${mine.name} is down.`
  const shown = await bringForward($, (await read($, assigned)) ?? mine)
  return health.text ? `${health.text} ${shown}` : shown
}

async function bringForward($: Dollar, mine: Assigned): Promise<string> {
  if (mine.headless) return `Bay ${mine.name} is headless: there is no window to show.`
  if (isShared((await config($)).drivers, mine)) {
    try {
      await $.mcp.call(mine.server, 'focus')
      return `Bay ${mine.name} brought to the front.`
    } catch {
      return `Could not bring bay ${mine.name} to the front.`
    }
  }
  let pid = await chromePid($, mine)
  // On macOS closing the last window leaves Chrome running with no window.
  const windows = pid
    ? await $.process.run([
        'osascript',
        '-e',
        `tell application "System Events" to count windows of (first process whose unix id is ${pid})`,
      ])
    : null
  const hasWindow = windows ? windows.exitCode !== 0 || Number(windows.stdout.trim()) > 0 : false
  if (!pid || !hasWindow) {
    // Closed or never opened: any browser call makes chrome-devtools-mcp
    // launch it again; open the bay's target URL (or a blank page).
    const bay = await effective($)
    try {
      await $.mcp.call(mine.server, 'new_page', { url: bay?.url ?? 'about:blank' })
    } catch {
      return `Could not reopen bay ${mine.name}.`
    }
    pid = await chromePid($, mine)
    if (!pid) return `Bay ${mine.name} reopened.`
  }
  const script = `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`
  const { exitCode } = await $.process.run(['osascript', '-e', script])
  if (exitCode === 0) return `Bay ${mine.name} brought to the front.`
  // Fallback: ask the browser itself to raise its first page.
  try {
    const pages = await $.mcp.call(mine.server, 'list_pages')
    const text = pages.content.map(c => c.text ?? '').join('\n')
    const id = Number(/^\s*(\d+):/m.exec(text)?.[1] ?? 1)
    await $.mcp.call(mine.server, 'select_page', { pageId: id, bringToFront: true })
    return `Bay ${mine.name} brought to the front.`
  } catch {
    return `Could not bring bay ${mine.name} to the front.`
  }
}


// bay_claim: this session's bay, taking the named one or the first free one
// when it has none.
async function claim($: Dollar, name?: string): Promise<string> {
  const mine = await read($, assigned)
  const { bays } = await config($)
  const wanted = name?.trim() ? bays.find(b => b.name.toLowerCase() === name.trim().toLowerCase() || b.id === name.trim()) : undefined
  if (name?.trim() && !wanted) return `No bay "${name}". Bays: ${bays.map(b => b.name).join(', ')}.`
  if (mine && (!wanted || wanted.id === mine.id)) {
    await touch($, true)
    return `This session already has bay ${mine.name}: use its tools (${toolPrefix(mine.server)}*).\n${await infoText($)}`
  }
  let why: string | null
  try {
    why = wanted ? await take($, wanted) : await assignFirstFree($)
  } catch (err) {
    why = failed('taking a bay', err).slice(`${PLUGIN}: `.length)
  }
  $.ui.invalidate('tool.list')
  await showStatus($)
  if (why) {
    await update($, note, () => why)
    return `No bay taken: ${why}.\n${await infoText($)}`
  }
  const now = await read($, assigned)
  return `Took bay ${now?.name}. Use its tools (${now ? toolPrefix(now.server) : ''}*); they may take a moment to appear.\n${await infoText($)}`
}

async function infoText($: Dollar): Promise<string> {
  const mine = await read($, assigned)
  const health = mine ? await ensureUp($, mine) : undefined
  await refreshRows($)
  const bay = await effective($)
  const list = await read($, rows)
  const out = [
    ...(health?.text ? [health.text] : []),
    bay
      ? `This session: bay ${bay.name}${health?.isUp === false ? ' (server down)' : ''} (${driverOf(bay)}, ${bay.headless ? 'headless' : 'visible'}) · app: ${bay.app ?? '—'} · url: ${bay.url ?? '—'} · port: ${bay.port ?? '—'} · notes: ${bay.notes ?? '—'}`
      : 'This session has no bay. Call bay_claim to take the first free one.',
    'All bays:',
  ]
  const now = list.some(r => r.usedAt) ? await $.clock.now() : 0
  for (const r of list) {
    const b = r.state === 'mine' && bay ? bay : r.state === 'taken' ? r.brief ?? {} : r
    const who = r.state === 'mine' ? (r.isDown ? 'this session, server down' : 'this session') : r.state === 'taken' ? 'another session' : 'free'
    const used = r.state === 'free' ? '' : r.usedAt ? ` · last browser call ${ago(now - r.usedAt)}` : ' · no browser call recorded'
    out.push(`- ${r.name}: ${who}${used}${summary(b) ? ` · ${summary(b)}` : ''}`)
  }
  const ports = list
    .filter(r => r.state === 'taken')
    .map(r => r.brief?.port)
    .filter(Boolean)
  out.push(ports.length ? `Ports used by other sessions' bays: ${ports.join(', ')}.` : 'No ports recorded by other sessions.')
  return out.join('\n')
}

// A hook that throws is skipped and the person sees "no hook answered"; each
// entry point answers with what failed instead.
function failed(what: string, err: unknown): string {
  const why = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message ?? '') : String(err ?? '')
  return `browser-bays: ${what} failed${why ? `: ${why}` : ''}`
}

// A button press that throws would do nothing visible; say what failed.
function safely($: Dollar, what: string, run: () => Promise<unknown>) {
  return async () => {
    try {
      await run()
    } catch (err) {
      $.ui.toast(failed(what, err))
    }
  }
}

async function restartPressed($: Dollar) {
  const mine = await read($, assigned)
  if (!mine) return $.ui.toast('This session has no bay.')
  const health = await ensureUp($, mine)
  await refreshRows($)
  $.ui.toast(health.text ?? `Bay ${mine.name}'s server is running.`)
}

async function openPane($: Dollar) {
  await refreshRows($)
  await $.ui.open({ id: PANE, title: 'Browser bays' })
}

async function bayCommand($: Dollar, args: string): Promise<{ text: string }> {
  const raw = args.trim()
  const [verb = '', ...restWords] = raw.split(/\s+/)
  const rest = raw.slice(verb.length).trim()
  const mine = await read($, assigned)

  if (!verb) {
    if (!mine) return { text: 'This session has no bay. Take one with /bay <name> (see /bays).' }
    const health = await ensureUp($, mine)
    await showStatus($)
    const bay = await effective($)
    if (!bay) return { text: 'This session has no bay. Take one with /bay <name> (see /bays).' }
    return {
      text: [
        ...(health.text ? [health.text] : []),
        `${bay.emoji} bay ${bay.name} · ${health.isUp ? '' : 'server down · '}${driverOf(bay)} · ${bay.headless ? 'headless' : 'visible'}`,
        `app: ${bay.app ?? '—'}`,
        `url: ${bay.url ?? '—'}`,
        `port: ${bay.port ?? '—'}`,
        `notes: ${bay.notes ?? '—'}`,
      ].join('\n'),
    }
  }
  if (verb === 'focus') return { text: await focus($) }

  if (verb === 'free') return { text: await freeCommand($, restWords) }

  if (verb === 'allow') {
    await openPane($)
    return { text: await allowText($) }
  }

  if (verb === 'headless') {
    if (!mine) return { text: 'This session has no bay.' }
    const on_ = restWords[0] === 'on' ? true : restWords[0] === 'off' ? false : !mine.headless
    await saveBay($, mine.id, { headless: on_ })
    await showStatus($)
    await update($, briefSent, () => null)
    return { text: `Bay ${mine.name} set to ${on_ ? 'headless' : 'visible'}. It applies the next time the bay starts (a new session, or /bay ${mine.name} from another one).` }
  }

  if (verb === 'driver') {
    const { drivers } = await config($)
    const names = Object.keys(drivers)
    if (!mine) return { text: 'This session has no bay.' }
    if (!restWords[0]) {
      return { text: `Bay ${mine.name} runs ${driverOf(mine)}. Drivers: ${names.map(n => `${n}${drivers[n]?.label ? ` (${drivers[n]?.label})` : ''}`).join(', ')}.` }
    }
    if (!drivers[restWords[0]]) return { text: `No driver "${restWords[0]}". Drivers: ${names.join(', ')} (add more under "drivers" in config.json).` }
    await saveBay($, mine.id, { driver: restWords[0] })
    await update($, briefSent, () => null)
    await showStatus($)
    return { text: `Bay ${mine.name} will run ${restWords[0]} the next time it starts (a new session, or taking it again from another session).` }
  }

  if (verb === 'app' || verb === 'url' || verb === 'notes' || verb === 'port') {
    if (!mine) return { text: 'This session has no bay.' }
    await setBrief($, { [verb]: rest })
    return { text: rest ? `This session's ${verb}: ${rest}` : `Cleared this session's ${verb}.` }
  }

  if (verb === 'save') {
    if (!mine) return { text: 'This session has no bay.' }
    const b = await read($, brief)
    await saveBay($, mine.id, b)
    await update($, brief, () => ({}))
    await writeSharedBrief($)
    return { text: `Saved as bay ${mine.name}'s defaults.` }
  }

  const { bays } = await config($)
  const bay = bays.find(b => b.name.toLowerCase() === verb.toLowerCase() || b.id === verb)
  if (!bay) return { text: `No bay "${verb}". Bays: ${bays.map(b => b.name).join(', ')}.` }
  if (mine?.id === bay.id) {
    const health = await ensureUp($, mine)
    await showStatus($)
    await refreshRows($)
    if (!health.isUp) return { text: health.text ?? `Bay ${bay.name} is down.` }
    return { text: health.text ? `${health.text} This session is on bay ${bay.name} ${bay.emoji}.` : `This session already holds bay ${bay.name}; its server is running.` }
  }
  const why = await take($, bay)
  await showStatus($)
  await refreshRows($)
  return { text: why ?? `Now on bay ${bay.name} ${bay.emoji}${mine ? ` (bay ${mine.name} released)` : ''}.` }
}

const isOurs = (server: string) => server.startsWith(`plugin:${PLUGIN}:`)

// This session's own bay, by the name /mcp lists or the manifest key.
const isMine = (server: string, mine: Assigned | null) =>
  Boolean(mine) && (server === mine?.server || server === `plugin:${PLUGIN}:${mine?.id}` || server === mine?.id)

// Whether a connect from outside this plugin (the session start, /mcp) is
// held: every bay but this session's own, and the servers config.json names.
// A reconnect of the own bay goes through; the launcher needs a fresh .want to
// claim it, and the new server's PID is adopted on the next check.
export async function isHeld($: Dollar, server: string): Promise<boolean> {
  const mine = await read($, assigned)
  if (mine && isMine(server, mine)) {
    const h = await holderOf($, mine)
    if (!h.isAlive) {
      await want($, mine)
      await update($, assigned, a => (a && a.id === mine.id ? { ...a, pid: undefined } : a))
    }
    return false
  }
  const { holdServers } = await config($)
  return isOurs(server) || holdServers.includes(server)
}

export const register: Register = on => {

  const held = {
    value: {
      isConnected: false as const,
      reason: 'disabled' as const,
      message: `held by ${PLUGIN}: this session uses its assigned bay`,
    },
  }

  on('mcp.connect', async ($, e, next) => {
    if (next.origin.plugin === PLUGIN) return next(e)
    return (await isHeld($, e.server)) ? held : next(e)
  }).catch(async ($, e, next) => {
    if (next.called || !isOurs(e.server)) return next(e)
    try {
      if (isMine(e.server, await read($, assigned))) return next(e)
    } catch {
      // Unknown assignment: hold, as for any other bay.
    }
    return held
  })

  // A bay given back stays connected until the session ends; hide its tools.
  on('tool.list', async ($, e, next) => {
    const result = await next(e)
    const gone = await read($, retired)
    if (!gone.length || !result.value) return result
    const prefixes = gone.map(id => toolPrefix(`plugin:${PLUGIN}:${id}`))
    return { value: result.value.filter(t => !prefixes.some(p => t.name.startsWith(p))) }
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'bays', description: 'Show the browser bays and which session holds each' })
    await $.command.register({
      name: 'bay',
      description: 'This session’s browser bay: /bay, /bay <name>, /bay focus, /bay allow, /bay free <name>, /bay driver <name>, /bay headless on|off, /bay app|url|port|notes <text>, /bay save',
    })
    await $.tool.register({
      name: 'bay_info',
      description:
        "Show this session's browser bay (driver, visible/headless, app, url, port, notes) and every other bay with what its session uses it for, including the dev-server ports other sessions have taken. Call before starting a dev server or a UI check.",
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'bay_claim',
      description:
        "Take a controlled browser bay for this session when it needs a browser and has none (bay_info says), or a named one. Returns the bay and the prefix of its browser tools. A bay unused for a while is given back on its own; call this again to get one.",
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string', description: 'A bay name from bay_info, e.g. "red"; omit for the first free one' } },
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: 'bay_describe',
      description:
        "Record what this session uses its browser bay for, so the person and other sessions see it: the app under test, the URL the browser should use, the dev-server port this session took, and free notes. Only the fields given change; an empty string clears one.",
      inputSchema: {
        type: 'object',
        properties: {
          app: { type: 'string', description: 'App under test, e.g. "Projects"' },
          url: { type: 'string', description: 'URL the bay browser targets, e.g. "http://localhost:3001"' },
          port: { type: 'string', description: 'Dev-server port this session uses, e.g. "3001"' },
          notes: { type: 'string', description: 'Anything else: test project, account, branch' },
        },
      },
      isDeferred: false,
    })
    const result = await next(e)
    lastUse = await $.clock.now()
    $.clock.every(60_000, () => {
      void idleCheck($).catch(() => undefined)
      void healthTick($).catch(() => undefined)
    })
    if (!(await read($, assigned))) {
      const { autoAssign, claimOn } = await config($)
      if (claimOn === 'demand') await update($, note, () => 'taken when an agent needs a browser')
      else if (autoAssign && e.isInteractive) {
        let why: string | null
        try {
          why = await assignFirstFree($)
        } catch (err) {
          // The note and toast carry the plugin's name already.
          why = failed('taking a bay', err).slice(`${PLUGIN}: `.length)
        }
        await update($, note, () => why)
        if (why) $.ui.toast(`browser-bays: ${why}`)
      }
    }
    await showStatus($)
    return result
  })

  // Tells the model which browser is its own and what it is for, with the
  // first prompt and again whenever that changes.
  on('prompt.submit', async ($, e, next) => {
    const bay = await effective($)
    const text = bay
      ? describe(bay)
      : 'Browser bay: this session has no controlled browser yet. When a task needs one (UI check, smoke test, screenshot), call the browser-bays bay_claim tool first; it says which tools to use.'
    if (text === (await read($, briefSent))) return next(e)
    await update($, briefSent, () => text)
    return next({ ...e, context: [...(e.context ?? []), text] })
  })

  // A failed call on this session's bay checks its server and restarts it if
  // it stopped, telling the model and the person.
  on('tool.call', { tool: /^mcp__plugin_browser-bays_/ }, async ($, e, next) => {
    await touch($)
    const ran = await next(e)
    await touch($)
    if (!('isError' in ran) || !ran.isError) return ran
    try {
      const mine = await read($, assigned)
      if (!mine || !e.tool.startsWith(toolPrefix(mine.server))) return ran
      const health = await ensureUp($, mine)
      if (!health.text) return ran
      $.ui.toast(health.text)
      return { ...ran, context: [...(ran.context ?? []), health.text] }
    } catch {
      return ran
    }
  }).catch(($, e, next) => next(e))

  on('tool.run', { tool: 'mcp__browser-bays__bay_info' }, async $ => {
    const text = await infoText($)
    return { result: text, text }
  }).catch(($, e, next) => {
    const text = failed('bay_info', next.error)
    return { result: text, text }
  })

  on('tool.run', { tool: 'mcp__browser-bays__bay_claim' }, async ($, e) => {
    const text = await claim($, (e as unknown as { name?: string }).name)
    return { result: text, text }
  }).catch(($, e, next) => {
    const text = failed('bay_claim', next.error)
    return { result: text, text }
  })

  on('tool.run', { tool: 'mcp__browser-bays__bay_describe' }, async ($, e) => {
    const input = e as unknown as Brief
    if (!(await read($, assigned))) return { deny: 'This session has no bay. Take one with bay_claim first.' }
    await setBrief($, { app: input.app, url: input.url, port: input.port, notes: input.notes })
    await showStatus($)
    const text = await infoText($)
    return { result: text, text }
  }).catch(($, e, next) => {
    const text = failed('bay_describe', next.error)
    return { result: text, text }
  })

  // Prints the bays too, so /bays answers where no pane can show (claude -p).
  on('command.run', { command: 'bays' }, async $ => {
    const text = await infoText($)
    await $.ui.open({ id: PANE, title: 'Browser bays' })
    return { text }
  }).catch(($, e, next) => ({ text: failed('/bays', next.error) }))

  on('command.run', { command: 'bay' }, async ($, e) => bayCommand($, e.args)).catch(($, e, next) => ({
    text: failed(`/bay ${e.args.trim()}`.trim(), next.error),
  }))

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const bay = await effective($)
    const { Box, Button, Text } = $.ui.resolve(e)
    if (!bay) {
      const why = await read($, note)
      return (
        <Box>
          <Text dimColor>◌ no browser bay{why ? ` (${why})` : ''} </Text>
          <Button key="bays" label="Bays" onPress={safely($, 'Bays', () => openPane($))} />
        </Box>
      )
    }
    const what = [bay.app, bay.url, bay.port ? `:${bay.port}` : undefined].filter(Boolean).join(' → ')
    const isDown = (await read($, down)) === bay.id
    return (
      <Box>
        <Text color={bay.color} bold>{isDown ? '○' : '●'} bay {bay.name}</Text>
        {isDown && <Text color="red"> · server down</Text>}
        <Text dimColor> · {driverOf(bay).replace(/-devtools$/, '')} · {bay.headless ? 'headless' : 'visible'}{what ? ` · ${what}` : ''} </Text>
        {isDown && <Button key="restart" label="Restart" onPress={safely($, 'Restart', () => restartPressed($))} />}
        {!isDown && !bay.headless && <Button key="focus" label="Focus" onPress={safely($, 'Focus', async () => { $.ui.toast(await focus($)) })} />}
        <Button key="bays" label="Bays" onPress={safely($, 'Bays', () => openPane($))} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const list = await read($, rows)
    const b = await read($, brief)
    const asking = await read($, freeing)
    const now = list.some(r => r.usedAt) ? await $.clock.now() : 0
    return (
      <Box flexDirection="column">
        {list.length === 0 && <Text dimColor>No bays configured.</Text>}
        {list.map(row => {
          const src: Brief = row.state === 'mine' ? { ...row, ...b } : row.state === 'taken' ? row.brief ?? {} : row
          const { app, url, port, notes } = src
          return (
            <Box key={row.id} flexDirection="column">
              <Box>
                <Text color={row.color} bold>● {row.name.padEnd(6)}</Text>
                <Text dimColor={row.state !== 'mine'}>
                  {' '}
                  {row.state === 'mine' ? (row.isDown ? 'this session · server down' : 'this session') : row.state === 'taken' ? `held (pid ${row.holderPid})` : 'free'}
                  {' · '}
                  {driverOf(row)}
                  {' · '}
                  {row.headless ? 'headless' : 'visible'}
                  {row.isChromeRunning ? ' · browser open' : ''}
                  {row.state !== 'free' ? (row.usedAt ? ` · used ${ago(now - row.usedAt)}` : ' · never used') : ''}{' '}
                </Text>
                {row.state === 'mine' && row.isDown && (
                  <Button key={`restart-${row.id}`} label="Restart" onPress={safely($, 'Restart', () => restartPressed($))} />
                )}
                {row.state === 'mine' && !row.isDown && !row.headless && (
                  <Button key={`focus-${row.id}`} label="Focus" onPress={safely($, 'Focus', async () => { $.ui.toast(await focus($)) })} />
                )}
                {row.state === 'free' && (
                  <Button
                    key={`take-${row.id}`}
                    label="Take"
                    onPress={safely($, 'Take', async () => {
                      const why = await take($, row)
                      await showStatus($)
                      await refreshRows($)
                      $.ui.toast(why ?? `Now on bay ${row.name}`)
                    })}
                  />
                )}
                {row.state === 'taken' && asking !== row.id && (
                  <Button
                    key={`free-${row.id}`}
                    label="Free"
                    onPress={safely($, 'Free', async () => {
                      await refreshRows($)
                      await update($, freeing, () => row.id)
                    })}
                  />
                )}
              </Box>
              {row.state === 'taken' && asking === row.id && (
                <Box>
                  <Text color={row.color}>
                    {'   '}Free bay {row.name}? Held by pid {row.holderPid}
                    {[app, notes].filter(Boolean).length ? ` (${[app, notes].filter(Boolean).join(' · ')})` : ''}. This stops its browser server; that session loses the bay.{' '}
                  </Text>
                  <Button
                    key={`free-confirm-${row.id}`}
                    label="Free it"
                    onPress={safely($, 'Free', async () => {
                      $.ui.toast(await freeBay($, row))
                    })}
                  />
                  <Button key={`free-cancel-${row.id}`} label="Cancel" onPress={safely($, 'Cancel', () => update($, freeing, () => null))} />
                </Box>
              )}
              {row.ruleState === 'none' && (
                <Box>
                  <Text dimColor>   edits ask under auto mode </Text>
                  <Button
                    key={`allow-${row.id}`}
                    label="Allow"
                    onPress={safely($, 'Allow', async () => {
                      $.ui.toast(await allowBay($, row))
                      await refreshRows($)
                    })}
                  />
                </Box>
              )}
              {row.ruleState === 'held' && <Text dimColor>   a deny or ask rule in your user settings keeps edits reviewed</Text>}
              <Text dimColor>   app: {app ?? '—'} · url: {url ?? '—'}{port ? ` · port ${port}` : ''}{notes ? ` · ${notes}` : ''}</Text>
            </Box>
          )
        })}
        <Button key="refresh" label="Refresh" onPress={safely($, 'Refresh', () => refreshRows($))} />
      </Box>
    )
  })
}
