import { ChevronRight, RotateCcw } from 'lucide-react'
import { JIRA_DEFAULTS, type AppSettings, type JiraPreferences } from '../bindings'
import { ActionButton } from '../components/ActionButton'
import { ImportDepth } from './JiraProgress'
import { Field } from '../components/Field'

export function JiraSettings({ settings, update }: { settings: AppSettings; update: (patch: Partial<AppSettings>) => void }) {
  const options = settings.jiraImport ?? JIRA_DEFAULTS
  const change = (patch: Partial<JiraPreferences>) => update({ jiraImport: { ...options, ...patch } })
  const choices = [
    ['comments', 'Comments'], ['subtasks', 'Subtasks'], ['linkedIssues', 'Parent and linked issues (Thorough)'],
    ['confluence', 'Referenced Confluence pages'], ['originalLanguage', 'Keep the original language'],
    ['identifyGaps', 'Identify missing requirements'],
  ] as const
  return <section className="wide-setting advanced-setting">
    <details>
      <summary><ChevronRight className="disclosure-chevron" size={14} aria-hidden="true" />Jira story requirements</summary>
      <div className="jira-settings">
        <p className="settings-note">Enable Jira issues above and use Codex or Claude Code. Review is always required. The prompt cannot grant access or change the output format.</p>
        <ImportDepth label="Default import depth" value={options.depth ?? 'standard'} onChange={depth => change({ depth })} />
        <p className="settings-note">Quick reads only the story. Standard includes up to 20 comments, 3 subtasks and 2 linked pages. Thorough allows 100 comments, 8 related issues and 5 linked pages. Only enabled sources are requested.</p>
        <div className="read-source-options">
          {choices.map(([key, label]) => {
            const disabled = key === 'confluence' && !settings.generationReadSources?.includes('confluence')
            return <label className="read-source-option" key={key}>
              <input type="checkbox" checked={!disabled && options[key]} disabled={disabled}
                onChange={event => change({ [key]: event.target.checked })} />{label}
            </label>
          })}
        </div>
        <Field label="Jira extraction instructions">
          <textarea rows={12} value={options.prompt} maxLength={8000} onChange={event => change({ prompt: event.target.value })} />
        </Field>
        <ActionButton variant="quiet" icon={RotateCcw} onClick={() => update({ jiraImport: JIRA_DEFAULTS })}>Restore Jira defaults</ActionButton>
      </div>
    </details>
  </section>
}
