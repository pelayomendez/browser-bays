// node --test server/ego-bay-mcp.test.mjs
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { createBay, parseOutput, serve, wrap } from './ego-bay-mcp.mjs'

const MARK = '@@browser-bays@@'
const opts = { bay: 'bay-1', space: '🔴 bay red', profile: '/tmp/p' }

// A fake ego-browser: records each script and answers with the given result.
function fakeEgo(answer) {
  const calls = []
  const run = async (args, script) => {
    calls.push({ args, script })
    const r = typeof answer === 'function' ? answer(script, calls.length) : answer
    return { code: 0, stdout: typeof r === 'string' ? r : `${MARK}${JSON.stringify(r)}\nundefined\n`, stderr: '' }
  }
  return { calls, run }
}

function rpc(bay, run) {
  const input = new PassThrough()
  const output = new PassThrough()
  serve(bay, { input, output, run })
  const lines = []
  output.on('data', d => lines.push(...String(d).trim().split('\n').map(l => JSON.parse(l))))
  let id = 0
  return async (method, params) => {
    const mine = ++id
    input.write(JSON.stringify({ jsonrpc: '2.0', id: mine, method, params }) + '\n')
    for (let i = 0; i < 200; i++) {
      const hit = lines.find(l => l.id === mine)
      if (hit) return hit
      await new Promise(r => setTimeout(r, 5))
    }
    throw new Error(`no answer to ${method}`)
  }
}

test('the wrapped script finds the bay space by name and starts as top-level await', () => {
  const s = wrap({ space: '🔴 bay red', page: 'p1', body: 'return 1;' })
  assert.ok(!/^await \(/.test(s))
  assert.match(s, /await __bay\(\);$/)
  assert.match(s, /s\.name === __name/)
  assert.match(s, /taskSpace\(__name\)/)
})

test('an ego profile is used only when creating the space', () => {
  const s = wrap({ space: 'x', egoProfile: 'Profile 2', page: 'p1', body: '' })
  assert.match(s, /taskSpace\(__name, \{ profileId: "Profile 2" \}\)/)
})

test('output splits into the marked result and what the script printed', () => {
  const { result, printed } = parseOutput(`hello\n${MARK}{"ok":true,"value":3}\nundefined\n`)
  assert.deepEqual(result, { ok: true, value: 3 })
  assert.equal(printed, 'hello')
})

test('initialize and tools/list answer over stdio', async () => {
  const ego = fakeEgo({ ok: true, value: null })
  const call = rpc(createBay(opts, ego.run), ego.run)
  const init = await call('initialize', { protocolVersion: '2025-06-18' })
  assert.equal(init.result.protocolVersion, '2025-06-18')
  const list = await call('tools/list')
  const names = list.result.tools.map(t => t.name)
  for (const n of ['run_script', 'navigate', 'snapshot', 'click', 'hand_off', 'take_back', 'focus']) assert.ok(names.includes(n), n)
  assert.equal(ego.calls.length, 0)
})

test('navigate runs in the bay session and returns the snapshot', async () => {
  const ego = fakeEgo({ ok: true, value: '- heading "Example"' })
  const call = rpc(createBay(opts, ego.run), ego.run)
  const res = await call('tools/call', { name: 'navigate', arguments: { url: 'https://example.com' } })
  assert.equal(res.result.content[0].text, '- heading "Example"')
  assert.deepEqual(ego.calls[0].args, ['nodejs'])
  assert.match(ego.calls[0].script, /page\.goto\("https:\/\/example\.com"\)/)
})

test('click passes its label to ego, for the agent cursor', async () => {
  const ego = fakeEgo({ ok: true, value: 'snap' })
  const call = rpc(createBay(opts, ego.run), ego.run)
  await call('tools/call', { name: 'click', arguments: { selector: '@4', label: 'open settings' } })
  assert.match(ego.calls[0].script, /page\.click\("@4", \{ label: "open settings" \}\)/)
})

test('a space the user holds stops the agent instead of taking it', async () => {
  const ego = fakeEgo({ ok: false, code: 'BAY_USER_CONTROL', spaceId: 3, ownership: 'user' })
  const call = rpc(createBay(opts, ego.run), ego.run)
  const res = await call('tools/call', { name: 'snapshot', arguments: {} })
  assert.equal(res.result.isError, true)
  assert.match(res.result.content[0].text, /user has control/)
  assert.ok(!/takeOverTaskSpace/.test(ego.calls[0].script))
})

test('take_back is the only path to takeOverTaskSpace', async () => {
  const ego = fakeEgo({ ok: true, value: 'Back in control of space 3' })
  const call = rpc(createBay(opts, ego.run), ego.run)
  const res = await call('tools/call', { name: 'take_back', arguments: {} })
  assert.match(res.result.content[0].text, /Back in control/)
  assert.match(ego.calls[0].script, /takeOverTaskSpace/)
})

test('new_page makes the new page current for later calls', async () => {
  const ego = fakeEgo((script, n) => (n === 1 ? { ok: true, value: 'p2' } : { ok: true, value: 'snap' }))
  const call = rpc(createBay(opts, ego.run), ego.run)
  await call('tools/call', { name: 'new_page', arguments: { url: 'https://a.test' } })
  await call('tools/call', { name: 'snapshot', arguments: {} })
  assert.match(ego.calls[1].script, /task\.page\("p2"\)/)
})

test('an unreachable ego service says what to do', async () => {
  const ego = fakeEgo('Failed to connect to ego_cli bootstrap\n')
  const bay = createBay(opts, ego.run)
  bay.state.launched = true // skip opening ego lite in the test
  const call = rpc(bay, ego.run)
  const res = await call('tools/call', { name: 'snapshot', arguments: {} })
  assert.equal(res.result.isError, true)
  assert.match(res.result.content[0].text, /BAY_NO_EGO/)
})
