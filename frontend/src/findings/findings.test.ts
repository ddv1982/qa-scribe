import { describe, expect, it } from 'vitest'
import { creationStarter } from '../app/creationFormats'
import { richEditorDocumentToHtml } from '../editor/editorDocument'
import { findingFixture } from '../test/fixtures'
import { findingCopyBody } from './copyBody'
import { findingFromTestCase } from './fromTestCase'
import { parseFindingMetadata, updateFindingMetadata } from './metadata'
import { findingSeverityValue, prepareFindingForEditing } from './severity'

const bodyJson = JSON.stringify({ schemaVersion: 1, doc: { type: 'doc', content: [
  { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Pay with a gift card' }] },
  { type: 'paragraph', content: [{ type: 'text', text: 'Steps:', marks: [{ type: 'bold' }] }] },
  { type: 'orderedList', attrs: { start: 1 }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pay with <b>card</b>' }] }] }] },
] } })

describe('findingFromTestCase', () => {
  it('puts the case content without its heading under Steps to reproduce and the remark under Actual result', () => {
    const html = richEditorDocumentToHtml(findingFromTestCase({ bodyJson, remark: 'Card <script>declined</script>' }))
    expect(html).toBe([
      '<h3>Environment</h3><p></p>',
      '<h3>Steps to reproduce</h3><p><strong>Steps:</strong></p><ol><li><p>Pay with &lt;b&gt;card&lt;/b&gt;</p></li></ol>',
      '<h3>Expected result</h3><p></p>',
      '<h3>Actual result</h3><p>Card &lt;script&gt;declined&lt;/script&gt;</p>',
      '<h3>Evidence</h3><p></p>',
      '<h3>Impact</h3><p></p>',
    ].join(''))
    expect(html).not.toContain('Pay with a gift card')
  })

  it('is the structured starter when the case has no content and no remark', () => {
    const empty = JSON.stringify({ schemaVersion: 1, doc: { type: 'doc', content: [] } })
    expect(richEditorDocumentToHtml(findingFromTestCase({ bodyJson: empty, remark: null })))
      .toBe(richEditorDocumentToHtml(creationStarter({ kind: 'finding', template: 'structured' })))
  })
})

describe('Finding metadata fields', () => {
  it('copies the one editable severity authority and leaves unrecognized custom severity unclassified', () => {
    expect(findingCopyBody('<p>Evidence</p>', '{"severity":"high"}')).toBe('<p><strong>Severity:</strong> High</p><p>Evidence</p>')
    expect(findingCopyBody('<p>Custom severity detail</p>', '{"severity":"urgentish"}')).toBe('<p>Custom severity detail</p>')
    expect(parseFindingMetadata('{"severity":"urgentish"}').severity).toBe('unspecified')
  })

  it('presents safe tester-facing defaults for old records', () => {
    expect(parseFindingMetadata(null)).toEqual({
      severity: 'unspecified',
      status: 'open',
      component: '',
      reference: '',
    })
  })

  it('preserves unknown metadata while updating structured fields', () => {
    const updated = updateFindingMetadata('{"source":"generation","severity":"low"}', {
      severity: 'critical',
      status: 'in_progress',
      component: 'Checkout',
    })

    expect(JSON.parse(updated ?? '{}')).toEqual({
      source: 'generation',
      severity: 'critical',
      status: 'in_progress',
      component: 'Checkout',
    })
  })

  it('omits default and blank fields instead of exposing JSON noise', () => {
    expect(updateFindingMetadata('{"status":"resolved"}', { status: 'open' })).toBeNull()
  })
})

describe('Finding severity preparation', () => {
  it('moves a generated standard Severity into the metadata authority for explicit editing and Copy', () => {
    const finding = findingFixture({ body: '<h2>Payment fails</h2><h3>Severity</h3><p>High</p><h3>Evidence</h3><p>Request failed.</p>' })
    expect(findingSeverityValue(finding)).toBe('high')
    const patch = prepareFindingForEditing(finding)!
    expect(JSON.parse(patch.metadataJson)).toEqual({ severity: 'high' })
    expect(patch.body).toBe('<h2>Payment fails</h2><h3>Evidence</h3><p>Request failed.</p>')
    expect(findingCopyBody(finding.body, finding.metadataJson)).toBe('<p><strong>Severity:</strong> High</p><h2>Payment fails</h2><h3>Evidence</h3><p>Request failed.</p>')
    expect(finding.body).toContain('<h3>Severity</h3>')
  })

  it('keeps custom severity content and image evidence while leaving its enum unclassified', () => {
    const finding = findingFixture({ body: '<h3>Severity</h3><p>Urgent in our release process</p><img src="qa-scribe-attachment://shared" data-attachment-id="shared"><h3>Impact</h3><p>Release blocked.</p>', metadataJson: '{"severity":"high","reference":"QA-42"}' })
    const patch = prepareFindingForEditing(finding)!
    expect(findingSeverityValue(finding)).toBe('unspecified')
    expect(JSON.parse(patch.metadataJson)).toEqual({ reference: 'QA-42' })
    expect(patch.body).toContain('<h3>Severity detail</h3>')
    expect(patch.body).toContain('Urgent in our release process')
    expect(patch.body).toContain('shared')
    expect(patch.body).toContain('Release blocked.')
    expect(prepareFindingForEditing(findingFixture({ body: '<h3>Severity</h3><p>Custom release rating</p>', metadataJson: '{"severity":"high"}' }))?.metadataJson).toBe('{}')
  })

  it('leaves freeform findings and their metadata unchanged when no structured severity exists', () => {
    const finding = findingFixture({ body: '<p>Custom &amp; literal &lt;Severity&gt; example.</p>', metadataJson: '{"severity":"critical"}' })
    expect(prepareFindingForEditing(finding)).toBeNull()
    expect(findingSeverityValue(finding)).toBe('critical')
  })
})
