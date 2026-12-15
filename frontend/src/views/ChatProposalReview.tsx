import { ChatProposalContent } from './ChatProposalContent'
import { memo, useMemo, useState } from 'react'
import type { ChatRef, RefinementProposal } from '../bindings'
import type { ProposalControls } from '../app/sessionChat.proposals'
import { ActionButton } from '../components/ActionButton'
import { RichDocumentPreview } from '../editor/RichDocumentPreview'
import { findingSeverityLabel, findingStatusLabel, parseFindingMetadata } from '../findings/metadata'
import { VisualProposalReview } from './VisualProposalReview'
import { parseRichEditorDocument } from '../editor/editorDocument'

export const ChatProposalReview = memo(function ChatProposalReview({ proposal, controls, reference, presentation = 'notes', noteSourceNeedsRefresh, onRegenerate }: { proposal: RefinementProposal; reference?: ChatRef; controls?: ProposalControls; presentation?: 'notes' | 'record'; noteSourceNeedsRefresh?: boolean; onRegenerate?: () => Promise<void> }) {
  const [reviewing, setReviewing] = useState(false)
  const isVisual = proposal.patch.kind === 'test_cases_visual'
  const status = proposal.state.kind
  const isNotePatch = proposal.target.kind === 'session' && proposal.patch.kind === 'note'
  const offeredAgain = controls?.undone?.has(proposal.id) ?? false
  const noteApplied = isNotePatch && (status === 'applied' || status === 'note_applied' || controls?.applied?.has(proposal.id)) && !offeredAgain
  const needsParsedDocs = !isVisual && (
    (isNotePatch && !noteApplied && (status === 'offered' || offeredAgain))
    || (!isNotePatch && presentation === 'record' && ['offered', 'staged', 'applied'].includes(status) && proposal.before.documentJson !== proposal.after.documentJson)
    || (!isNotePatch && presentation !== 'record' && reviewing)
  )
  const before = useMemo(
    () => (needsParsedDocs ? parseRichEditorDocument(proposal.before.documentJson) : null),
    [needsParsedDocs, proposal.before.documentJson],
  )
  const after = useMemo(
    () => (needsParsedDocs ? parseRichEditorDocument(proposal.after.documentJson) : null),
    [needsParsedDocs, proposal.after.documentJson],
  )
  if (proposal.patch.kind === 'test_cases_visual') {
    return <VisualProposalReview proposal={proposal} visual={proposal.patch.visual} reference={reference} controls={controls} />
  }
  const pending = controls?.pending.has(proposal.id) ?? false
  const error = controls?.errors[proposal.id]
  if (isNotePatch) {
    const undoable = controls?.undoable?.has(proposal.id) ?? false
    if (noteApplied) return <section className="chat-proposal chat-proposal--record" aria-label="Note update">
      {error ? null : <p role="status">Note updated</p>}
      {undoable ? <div className="chat-buttons"><ActionButton variant="secondary" disabled={pending} onClick={() => void controls?.onAction(proposal.id, 'undo')}>Undo</ActionButton></div> : null}
      {error ? <p className="chat-error" role="alert">{error}</p> : null}
    </section>
    if (status !== 'offered' && !offeredAgain) return null
    return <section className="chat-proposal chat-proposal--record" aria-label="Suggested note">
      {after ? <ChatProposalContent before={controls?.noteBefore ?? before} after={after} /> : null}
      {noteSourceNeedsRefresh ? <>
        <p className="chat-help">Refresh this suggestion against the current Note before applying it.</p>
        {onRegenerate ? <ActionButton variant="secondary" type="button" onClick={() => void onRegenerate()}>Regenerate suggestion</ActionButton> : null}
      </> : controls?.onUpdate ? <div className="chat-buttons">
        <ActionButton variant="secondary" disabled={pending || Boolean(controls.applyUnavailable)} onClick={() => void controls.onUpdate?.(proposal.id)}>Update note</ActionButton>
      </div> : null}
      {controls?.applyUnavailable ? <p className="chat-help">{controls.applyUnavailable}</p> : null}
      {error ? <p className="chat-error" role="alert">{error}</p> : null}
    </section>
  }
  if (presentation === 'record') {
    if (status === 'applied' && !error) return <p role="status">{proposal.target.kind === 'finding' ? 'Finding updated' : 'Test cases updated'}</p>
    if (!['offered', 'staged', 'applied'].includes(status) && !error) return null
    const prepared = controls?.preparedOnly?.has(proposal.id)
    return <section className="chat-proposal chat-proposal--record" aria-label={`Suggested changes for ${proposal.before.title}`}>
      {proposal.before.title !== proposal.after.title ? <><h3>Title</h3><p>{proposal.after.title}</p></> : null}
      {proposal.before.documentJson !== proposal.after.documentJson && after ? <ChatProposalContent before={before} after={after} /> : null}
      {proposal.target.kind === 'finding' ? <FindingMetadataChanges proposal={proposal} /> : null}
      {controls && (status === 'offered' || status === 'applied' || prepared) ? <div className="chat-buttons">
        <ActionButton variant="secondary" disabled={pending || Boolean(controls.applyUnavailable)} onClick={() => void controls.onUpdate?.(proposal.id)}>{proposal.target.kind === 'finding' ? 'Update finding' : 'Update test cases'}</ActionButton>
        {prepared ? <ActionButton variant="secondary" disabled={pending} onClick={() => void controls.onAction(proposal.id, 'abandon')}>Keep current edits</ActionButton> : null}
      </div> : null}
      {controls?.applyUnavailable ? <p className="chat-help">{controls.applyUnavailable}</p> : null}
      {error ? <p className="chat-error" role="alert">{error}</p> : null}
    </section>
  }
  return <section className="chat-proposal" aria-label={`Local refinement for ${proposal.before.title}`}>
    <p>Suggested local refinement. {status === 'offered' ? 'Not applied.' : status === 'staged' ? !controls ? 'The local refinement decision is unresolved.' : controls.preparedOnly?.has(proposal.id) ? 'Recovered suggestion awaiting review. The current record has not been replaced.' : 'Changes are applied to the local editor and not saved. Use the record Save control.' : status === 'saved' ? 'Saved through the record editor.' : status === 'dismissed' ? 'Dismissed.' : status === 'reverted' ? 'Superseded save restored.' : status === 'abandoned' ? 'Prepared change abandoned. The current editor was retained.' : 'Undone or discarded.'}</p>
    <ActionButton variant="secondary" onClick={() => setReviewing(value => !value)} aria-expanded={reviewing}>
      {reviewing ? 'Hide refinement review' : 'Review refinement'}
    </ActionButton>
    {reviewing ? <div className="chat-proposal-comparison">
      <section aria-label="Before refinement"><h3>Before</h3><p>{proposal.before.title}</p>
        {before ? <RichDocumentPreview value={before} ariaLabel="Before refinement body" /> : null}
      </section>
      <section aria-label="After refinement"><h3>Suggested</h3><p>{proposal.after.title}</p>
        {after ? <RichDocumentPreview value={after} ariaLabel="Suggested refinement body" /> : null}
      </section>
      {proposal.target.kind === 'finding' ? <FindingMetadataChanges proposal={proposal} /> : null}
      {controls ? <div className="chat-buttons">
        {status === 'offered' || status === 'staged' ? <ActionButton variant="primary" disabled={pending || Boolean(controls.applyUnavailable)} onClick={() => void controls.onAction(proposal.id, 'stage')}>Apply to editor</ActionButton> : null}
        {status === 'offered' ? <ActionButton variant="secondary" disabled={pending} onClick={() => void controls.onAction(proposal.id, 'dismiss')}>Dismiss proposal</ActionButton> : null}
        {status === 'staged' && controls.preparedOnly?.has(proposal.id) ? <ActionButton variant="secondary" disabled={pending} onClick={() => void controls.onAction(proposal.id, 'abandon')}>Keep current edits</ActionButton> : null}
        {status === 'staged' ? <ActionButton variant="secondary" disabled={pending || Boolean(controls.applyUnavailable)} onClick={() => void controls.onAction(proposal.id, 'undo')}>Undo refinement</ActionButton> : null}
      </div> : null}
    </div> : null}
    {controls?.applyUnavailable ? <p className="chat-help">{controls.applyUnavailable}</p> : null}
    {error ? <p className="chat-error" role="alert">{error}</p> : null}
  </section>
})

function FindingMetadataChanges({ proposal }: { proposal: RefinementProposal }) {
  const before = parseFindingMetadata(proposal.before.metadataJson)
  const after = parseFindingMetadata(proposal.after.metadataJson)
  const changes = [
    { label: 'Severity', before: findingSeverityLabel(before.severity), after: findingSeverityLabel(after.severity) },
    { label: 'Status', before: findingStatusLabel(before.status), after: findingStatusLabel(after.status) },
    { label: 'Component', before: before.component || 'Not set', after: after.component || 'Not set' },
    { label: 'Reference', before: before.reference || 'Not set', after: after.reference || 'Not set' },
  ].filter(change => change.before !== change.after)
  if (!changes.length) return null
  return <section aria-label="Suggested finding field changes"><h3>Finding fields</h3><dl>
    {changes.map(change => <div key={change.label}><dt>{change.label}</dt><dd>{change.before} to {change.after}</dd></div>)}
  </dl></section>
}
