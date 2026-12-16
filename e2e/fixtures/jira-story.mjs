import assert from 'node:assert/strict'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const server = 'qa_scribe_atlassian'
const cloudId = 'shop-cloud'
const key = 'SHOP-412'
const url = 'https://shop.atlassian.net'
const emit = item => process.stdout.write(JSON.stringify({ type: 'item.completed', item }) + '\n')
const answer = text => emit({ type: 'agent_message', text })
const read = (tool, args, data) => emit({
  type: 'mcp_tool_call', server, tool, arguments: args, status: 'completed',
  result: { content: [{ type: 'text', text: JSON.stringify(data) }] },
})

export async function jiraStoryFixture(args) {
  if (args.includes('mcp') && args.includes('get')) {
    process.stderr.write('No MCP server named qa_scribe_atlassian\n')
    process.exitCode = 1
    return
  }
  const enabled = args.some(arg => arg.includes('qa_scribe_atlassian.url'))
  if (args.includes('mcp') && args.includes('list')) {
    const servers = enabled ? [{ name: server, enabled, auth_status: 'o_auth',
      transport: { type: 'streamable_http', url: 'https://mcp.atlassian.com/v2/mcp?tools=all' } }] : []
    // Chat inherits user servers. A dotted name only prevents Generate from disabling that server.
    if (process.env.QA_SCRIBE_E2E_AUTH_PROVIDER) servers.push({ name: 'other.server', enabled: true })
    process.stdout.write(JSON.stringify(servers))
    return
  }
  let prompt = ''
  for await (const chunk of process.stdin) prompt += chunk
  const flag = join(process.env.QA_SCRIBE_E2E_FIXTURE_DIR, 'jira-retrieved')
  if (prompt.startsWith('QA_SCRIBE_JIRA_READ_V1')) {
    assert.equal(enabled, true)
    assert.ok(args.some(arg => arg.endsWith('enabled_tools=["getAccessibleAtlassianResources","getJiraIssue"]')))
    assert.match(prompt, /SHOP-412/)
    read('getAccessibleAtlassianResources', {}, {
      data: { resources: [{ cloudId, url, products: [{ id: 'jira', access: 'read-write' }] }] },
    })
    const verification = !prompt.includes('acceptance fields including custom fields')
    const refreshed = existsSync(flag) && !verification
    read('getJiraIssue', { cloudId, issueIdOrKey: key }, {
      key, fields: { summary: 'Reset a password', description: (refreshed ? 'Expire links after 30 minutes.' : 'Expire links after 15 minutes.') +
        ' ' + url + '/wiki/spaces/T/pages/111/Policy ' + url + '/wiki/spaces/T/pages/222/Access' },
    })
    writeFileSync(flag, 'read')
    answer('done')
    process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 215, output_tokens: 12, cached_input_tokens: 100 } }) + '\n')
    return
  }
  if (prompt.startsWith('QA_SCRIBE_JIRA_CONTEXT_V1')) {
    if (!prompt.includes('listJiraIssueComments')) {
      assert.ok(args.some(arg => arg.endsWith('enabled_tools=["getConfluenceContent"]')))
      assert.ok(prompt.includes('222') && !prompt.includes('111'))
      read('getConfluenceContent', { cloudId, pageId: '222' }, {
        id: '222', title: 'Recovery policy', body: { storage: { value: '<p>Notify the account owner.</p>' } },
      })
      answer('done')
      return
    }
    assert.ok(prompt.includes('111') && prompt.includes('222'))
    read('getConfluenceContent', { cloudId, pageId: '111' }, {
      id: '111', title: 'Expiry rules', body: { markdown: 'Background. '.repeat(5600) + '\n# Expiry\nLinks must expire.' },
    })
    read('getConfluenceContent', { cloudId, pageId: '222' }, { id: '222', title: 'Recovery policy', body: '' })
    assert.match(prompt, /SHOP-412/)
    read('listJiraIssueComments', { cloudId, issueIdOrKey: key }, { comments: [{ id: '18', body: 'Do we also revoke active sessions?' }], total: 1 })
    answer('done')
    return
  }
  assert.equal(enabled, false)
  if (prompt.startsWith('QA_SCRIBE_JIRA_EXTRACT_V1')) {
    if (prompt.includes('Supplementary source only.')) {
      assert.ok(prompt.includes('Notify the account owner.') && !prompt.includes('Expire links') && !prompt.includes('Background.'))
      answer(JSON.stringify({ goal: 'Notify the owner.', points: [
        { kind: 'context', source: 'Confluence/222', text: 'Notify the account owner.', quote: 'Notify the account owner.' },
      ] }))
      return
    }
    assert.ok(prompt.includes('Links must expire.'))
    const refreshed = prompt.includes('Expire links after 30 minutes.')
    const text = refreshed ? 'Expire links after 30 minutes.' : 'Expire links after 15 minutes.'
    assert.ok(prompt.includes(text))
    answer(JSON.stringify({ goal: 'Ensure reset links expire.', points: [
      { kind: 'acceptance', source: 'SHOP-412/description', text, quote: text, previousId: refreshed ? 'AC-1' : null },
      { kind: 'question', source: 'SHOP-412/comment/18', text: 'Should sessions be revoked?', quote: 'Do we also revoke active sessions?' },
    ] }))
    return
  }
  assert.match(prompt, /AC-1 Expire links after 15 minutes/)
  assert.match(prompt, /jira_context/)
  assert.equal(prompt.split('Expire links after 15 minutes.').length, 2)
  const tag = prompt.match(/<html_fragment_[a-f0-9]+>/)?.[0]
  assert.ok(tag)
  answer(`${tag}<h2>Password reset</h2><h3>Expired link</h3><p>Open the link after 16 minutes.</p><p>Expected result: Link rejected.</p><p>Covers: AC-1</p>${tag.replace('<', '</')}`)
}
