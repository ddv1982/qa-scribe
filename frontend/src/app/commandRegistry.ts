import type { AppController } from './useAppController'
import { primaryShortcutLabel } from './platformShortcuts'
import { creationAiActive, shownCreationMode } from './creationMode'

export type AppCommandId =
  | 'creation.save'
  | 'session.new'
  | 'session.sheet'
  | 'jira.import'
  | 'testware.new'
  | 'finding.new'
  | 'testware.ai'
  | 'finding.ai'
  | 'view.note'
  | 'view.testware'
  | 'view.findings'
  | 'library.testware'
  | 'library.findings'
  | 'help.open'
  | 'settings.open'
  | 'settings.close'
  | 'ai.configure'
  | 'settings.save'
  | 'providers.refresh'
  | 'sessions.load-all'

export type AppCommand = {
  id: AppCommandId
  label: string
  description: string
  keywords: string[]
  shortcut?: { key: string; display: string }
  available: boolean
  run: () => void
}

export function createCommandRegistry(controller: AppController, openHelp: () => void, openSessionSheet: () => void, importStory: () => void): AppCommand[] {
  const hasSession = Boolean(controller.activeSession)
  const draft = controller.creationIntent
  // A draft opened with AI starts in Generate, which needs a ready provider; without one these commands are unavailable.
  const aiCreation = hasSession && !controller.isBusy && creationAiActive(controller)
  return [
    // Save belongs to Write: in Generate mode the draft's fields are hidden, so the shortcut does nothing.
    command('creation.save', 'Save draft', 'Save the active creation draft.', ['save'], 's', Boolean(draft?.title.trim()) && Object.keys(draft?.imageOperations ?? {}).length === 0 && ['editing', 'uncertain'].includes(draft?.phase.state ?? '')
      && Boolean(draft && shownCreationMode(draft, creationAiActive(controller)) === 'write'), () => void controller.creation.save()),
    command('session.new', 'New Session', 'Create a blank testing Session.', ['create', 'capture'], 'n', controller.canSwitchSession, () => void controller.handleNewSession()),
    command('session.sheet', 'Session sheet', 'Set the charter, timebox and debrief for this Session.', ['charter', 'timebox', 'debrief', 'reference'], undefined, hasSession, openSessionSheet),
    command('jira.import', 'Import Jira story', 'Review or refresh requirements for this Session.', ['ticket', 'acceptance criteria', 'issue', 'Jira'], undefined, hasSession && !controller.isBusy && !draft, importStory),
    command('testware.new', 'Create test cases', 'Create a test case in the active Session.', ['test cases', 'draft'], undefined, hasSession && !controller.isBusy, () => void controller.handleManualTestware()),
    command('finding.new', 'Create finding', 'Create a Finding in the active Session.', ['bug', 'risk', 'issue'], undefined, hasSession && !controller.isBusy, () => void controller.handleManualFinding()),
    command('testware.ai', 'Create test cases with AI', 'Review AI options before generating test cases from the Note.', ['generate', 'AI'], undefined, aiCreation && !controller.pendingAiActions.testware, () => void controller.openGenerationPreflight('testware')),
    command('finding.ai', 'Create finding with AI', 'Review AI options before generating a finding from the Note.', ['generate', 'AI'], undefined, aiCreation && !controller.pendingAiActions.finding, () => void controller.openGenerationPreflight('finding')),
    command('view.note', 'Open Sessions', 'Browse Sessions and show the active Session note.', ['capture', 'editor'], '1', true, () => controller.setActiveView('sessions')),
    command('view.testware', 'Open Session Test cases', 'Show Test cases owned by the active Session.', ['test cases', 'output'], '2', hasSession, () => controller.setActiveView('testware')),
    command('view.findings', 'Open Session Findings', 'Show Findings owned by the active Session.', ['bugs', 'risks', 'output'], '3', hasSession, () => controller.setActiveView('findings')),
    command('library.testware', 'Open Library: Test cases', 'Browse Test cases across all Sessions.', ['cross-session', 'test cases', 'output'], undefined, true, () => controller.setActiveView('testware-library')),
    command('library.findings', 'Open Library: Findings', 'Browse Findings across all Sessions.', ['cross-session', 'bugs', 'risks'], undefined, true, () => controller.setActiveView('findings-library')),
    command('help.open', 'Open Help', 'Capture evidence, create useful output, and reopen your work.', ['getting started', 'example', 'copy', 'privacy', 'feedback'], undefined, true, openHelp),
    command('settings.open', 'Open Settings', 'Configure appearance, AI execution, and templates.', ['preferences'], ',', true, () => controller.openSettingsSection()),
    command('settings.close', 'Back to Workspace', 'Return to the view you opened Settings from.', ['close settings', 'return'], undefined, controller.activeView === 'settings', controller.closeSettings),
    command('ai.configure', 'Configure AI Execution', 'Open model, reasoning, and CLI-default Settings.', ['provider', 'Codex', 'model', 'reasoning'], undefined, true, () => controller.openSettingsSection('ai-execution-settings')),
    command('settings.save', 'Save Settings', 'Save explicit Settings changes.', ['apply'], 's', controller.activeView === 'settings' && controller.settingsDirty && !controller.isBusy && !controller.settingsWritePending, () => void controller.handleSaveSettings()),
    command('providers.refresh', 'Refresh CLI Configuration', 'Check provider readiness and default configuration again.', ['AI', 'Codex', 'model'], undefined, !controller.isBusy, () => void controller.handleRefreshProviderStatus()),
    command('sessions.load-all', 'Load All Sessions', 'Load the complete local Session library.', ['older', 'history'], undefined, !controller.sessionLibraryComplete && !controller.isBusy, () => void controller.handleLoadSessionLibrary()),
  ]
}

function command(
  id: AppCommandId,
  label: string,
  description: string,
  keywords: string[],
  key: string | undefined,
  available: boolean,
  run: () => void,
): AppCommand {
  return {
    id,
    label,
    description,
    keywords,
    shortcut: key ? { key, display: primaryShortcutLabel(key) } : undefined,
    available,
    run,
  }
}
