import { logTurn } from './ask-ai-log-provider.mjs'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { emit, executeMarker, jsonLines, record, reserveInvocation } from './chat-authorization-common.mjs'
import { catalogObservation, copilotCatalog } from './chat-authorization-catalog.mjs'

const optionId = (approved, id) => `${approved ? 'approve' : 'deny'}-marker${id === 'fixture-permission' ? '' : `-${id}`}`

export function authorizationTurn(provider, prompt, complete, requestPermission) {
  const directory = process.env.QA_SCRIBE_E2E_FIXTURE_DIR
  const configuration = JSON.parse(readFileSync(join(directory, 'authorization-case.json'), 'utf8'))
  const index = reserveInvocation(directory, `${provider}-auth`)
  const marker = join(directory, `${provider}-auth-${index}.executed.json`)
  const sequence = configuration.mode === 'reads'
  const bulk = configuration.mode === 'bulk' || sequence
  const pending = new Map()
  let resolved = 0
  const issue = (ordinal) => {
    const id = bulk ? `fixture-permission-${index}-${ordinal}` : 'fixture-permission'
    const path = bulk ? join(directory, `${provider}-auth-${index}.tool-${ordinal}.executed.json`) : marker
    const read = (sequence && ordinal <= 11) || configuration.mode === 'singleRead'
    const tool = read ? (ordinal % 2 ? 'getJiraIssue' : 'listJiraIssueComments') : null
    const input = read ? { cloudId: 'demo', issueIdOrKey: 'SHOP-' + ordinal } : { command: 'fixture-marker-child', marker: path }
    pending.set(id, { path, ordinal, input })
    record(directory, `${provider}-auth-${index}.request-${ordinal}.json`, { id, marker: path })
    requestPermission(path, id, tool, input)
  }
  record(directory, `${provider}-auth-${index}.prompt.json`, { prompt, configuration })
  record(directory, `${provider}-auth-${index}.started`, process.pid)
  if (configuration.mode === 'policy') {
    record(directory, `${provider}-auth-${index}.policy.json`, { decision: 'deny', source: 'provider-policy' })
    complete('Provider policy denied the marker tool. No child executed.')
  } else if (bulk && !sequence) {
    for (let ordinal = 1; ordinal <= 3; ordinal += 1) issue(ordinal)
  } else issue(1)
  return (approved, wire) => {
    const id = provider === 'claude' ? wire.response?.request_id : wire.id
    const request = pending.get(id)
    assert.ok(request, `Unknown or duplicate permission correlation: ${id}`)
    const expected = provider === 'claude'
      ? { type: 'control_response', response: { subtype: 'success', request_id: id, response: approved
        ? { behavior: 'allow', updatedInput: request.input }
        : { behavior: 'deny', message: 'User denied permission' } } }
      : provider === 'copilot'
        ? { jsonrpc: '2.0', id, result: { outcome: { outcome: 'selected', optionId: optionId(approved, id) } } }
        : { id, result: { action: approved ? 'accept' : 'decline', content: {} } }
    assert.deepEqual(wire, expected, 'Permission replies must retain exact correlation and ordinary once-only semantics')
    if (bulk) assert.equal(approved, !sequence || request.ordinal <= 11, 'Only the requested marker tools may run')
    pending.delete(id)
    resolved += 1
    record(directory, `${provider}-auth-${index}.${bulk ? `decision-${request.ordinal}` : 'decision'}.json`, { approved, wire })
    if (approved) executeMarker(request.path)
    if (sequence && resolved < 12) issue(resolved + 1)
    else if (sequence) complete('Read sequence complete.')
    else if (bulk && resolved === 3) issue(4)
    else if (!pending.size) complete(bulk ? 'Four independent marker children executed after response approval.'
      : approved ? 'Marker child executed once after approval.' : 'Marker tool denied. No child executed.')
  }
}

export function providerFixture(provider, argv) {
  if (!process.env.QA_SCRIBE_E2E_AUTH_PROVIDER && process.env.QA_SCRIBE_E2E_LOG_PROVIDER !== provider) {
    console.error('Provider fixture is unavailable outside the dedicated authorization workflow')
    process.exitCode = 1
    return
  }
  if (argv.includes('--help')) {
    process.stdout.write(provider === 'copilot'
      ? 'Usage: copilot --prompt <prompt> --model <model> --acp\n'
      : 'Usage: claude --model <model> --input-format stream-json\n')
    return
  }
  if (argv.includes('--version') || argv[0] === 'version') {
    catalogObservation(provider, 'version')
    process.stdout.write(provider === 'claude' ? '2.1.50 (Claude Code)\n' : '1.0.70\n')
    return
  }
  if (argv[0] === 'auth') { catalogObservation(provider, 'auth.status'); emit({ loggedIn: true }); return }
  if (provider === 'claude') claude(argv)
  else if (argv.includes('--server')) copilotCatalog()
  else if (argv.includes('--acp')) copilot()
  else throw new Error(`Unexpected ${provider} fixture probe: ${argv.join(' ')}`)
}

function claude(argv) {
  if (!argv.includes('--input-format') || !argv.includes('stream-json')) throw new Error('Claude requires native duplex stdin')
  let authorize
  jsonLines(async (message) => {
    if (message.type === 'control_request' && message.request.subtype === 'initialize') {
      const catalog = message.request_id === 'qa-scribe-model-catalog'
      if (catalog) catalogObservation('claude', 'initialize.catalog')
      emit({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
        response: catalog ? { models: [{ value: 'fixture-model', displayName: 'Fixture model' }] } : {} } })
    } else if (message.type === 'user' && process.env.QA_SCRIBE_E2E_LOG_PROVIDER === 'claude') {
      const content = message.message.content
      const prompt = typeof content === 'string' ? content : content.map((part) => part.text).join('')
      const text = await logTurn('claude', argv, prompt)
      emit({ type: 'result', subtype: 'success', is_error: false, result: text })
    } else if (message.type === 'user') {
      authorize = authorizationTurn('claude', message.message.content,
        (text) => emit({ type: 'result', subtype: 'success', is_error: false, result: text }),
        (_marker, id, tool, input) => emit({ type: 'control_request', request_id: id,
          request: { subtype: 'can_use_tool', tool_name: tool ? 'mcp__claude_ai_Atlassian_MCP__' + tool : 'Bash', input } }))
    } else if (message.type === 'control_response' && authorize) {
      authorize(message.response?.response?.behavior === 'allow', message)
    } else throw new Error(`Unexpected Claude message: ${JSON.stringify(message)}`)
  })
}

function copilot() {
  let sessionId
  let promptId
  let authorize
  const rpc = (id, result) => emit({ jsonrpc: '2.0', id, result })
  jsonLines((message) => {
    if (message.method === 'initialize') rpc(message.id, { protocolVersion: 1, agentCapabilities: {} })
    else if (message.method === 'session/new') {
      sessionId = `fixture-session-${process.pid}`
      rpc(message.id, { sessionId })
    } else if (message.method === 'session/prompt') {
      if (message.params.sessionId !== sessionId) throw new Error('Copilot session mismatch')
      promptId = message.id
      authorize = authorizationTurn('copilot', message.params.prompt.map((part) => part.text).join(''), (text) => {
        emit({ jsonrpc: '2.0', method: 'session/update', params: { sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
        rpc(promptId, { stopReason: 'end_turn' })
       }, (marker, id) => emit({ jsonrpc: '2.0', id, method: 'session/request_permission',
         params: { sessionId, toolCall: { toolCallId: `marker-child-${id}`, title: 'Execute the marker child once', rawInput: { marker } },
           options: [{ optionId: optionId(true, id), name: 'Approve once', kind: 'allow_once' },
             { optionId: optionId(false, id), name: 'Deny', kind: 'reject_once' }] } }))
    } else if (message.result && authorize) {
      authorize(message.result?.outcome?.optionId === optionId(true, message.id), message)
    } else throw new Error(`Unexpected Copilot message: ${JSON.stringify(message)}`)
  })
}
