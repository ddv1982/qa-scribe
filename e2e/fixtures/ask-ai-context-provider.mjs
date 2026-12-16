import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

export const contextResponse = 'Synthetic record context received. No external tool or Jira operation was performed.'

/**
 * The labelled messages of one Chat input, each with its record context, and the instructions before
 * them. A test run conversation sends its report in the instructions, so a spec reads it there.
 */
export function inspectContextInput(input, validateAssistant = true) {
  const messages = []
  let instructions = null
  let current
  for (const block of input) {
    if (block.type === 'localImage') {
      assert.equal(current?.role, 'user')
      current.images.push({ path: block.path, sha256: createHash('sha256').update(readFileSync(block.path)).digest('hex') })
      continue
    }
    assert.equal(block.type, 'text')
    instructions ??= block.text.split(/\nMESSAGE \S+ (?:User|Assistant)\n/)[0]
    const frames = [...block.text.matchAll(/(?:^|\n)MESSAGE (\S+) (User|Assistant)\n([^\n]*)(?:\nMESSAGE_CONTEXT_JSON\n([^\n]*))?/g)]
    for (const frame of frames) {
      let context = frame[4] ? JSON.parse(frame[4]) : { kind: 'session' }
      if (context.unchangedFromMessageId) {
        const previous = messages.find(message => message.id === context.unchangedFromMessageId)
        assert.ok(previous && previous.context.snapshot)
        context = previous.context
      }
      assert.ok(['session', 'finding', 'test_cases_draft'].includes(context.kind))
      if (context.kind === 'finding' && typeof context.snapshot.bodyMarkdown === 'string') {
        assert.ok(Buffer.byteLength(frame[4]) <= 32 * 1024)
      } else if (context.kind !== 'session') {
        assert.equal(JSON.parse(context.snapshot.documentJson).schemaVersion, 1)
        assert.equal(context.snapshot.localFingerprint.length, 64)
        assert.equal(context.snapshot.storedBaseToken.length, 64)
        assert.ok(Buffer.byteLength(frame[4]) <= (context.kind === 'test_cases_draft' ? 64 : 32) * 1024)
      }
      current = { id: frame[1], role: frame[2].toLowerCase(), text: JSON.parse(frame[3]), context, images: [] }
      if (validateAssistant && current.role === 'assistant') assert.equal(current.text, contextResponse)
      messages.push(current)
    }
  }
  assert.ok(messages.length > 0 && messages.length % 2 === 1)
  messages.forEach((message, index) => assert.equal(message.role, index % 2 ? 'assistant' : 'user'))
  return { instructions, messages, response: contextResponse, realVision: false, externalWrites: false }
}
