import { ArrowLeft, BrainCircuit, ChevronRight, Cpu, Loader2, RefreshCw, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { ActionButton } from '../components/ActionButton'
import { SaveSettingsButton } from '../components/Common'
import { ModelCombobox, ProviderGlyph } from '../components/ModelSelector'
import { Field } from '../components/Field'
import { ThemeToggle } from '../components/ThemeToggle'
import {
  effectiveSelection,
  modelForProvider,
  modelOverrideForProvider,
  originSummary,
  providerModelDefaults,
  providerReasoningDefaults,
  reasoningEffortsFor,
} from '../settings/defaults'
import type { AiProvider, AppSettings, ProviderStatus } from '../tauri'
import type { BusyAction, ProviderDiscoveryUiState, SettingsSaveState, ThemePreference } from '../ui/types'
import { catalogSelectorEnabled } from '../settings/catalog'
import { ApplicationLogsSettings } from './ApplicationLogsSettings'
import { GenerationReadSourcesSetting } from './GenerationReadSourcesSetting'
import { JiraSettings } from '../jira/JiraSettings'
import { TemplatesView } from './TemplatesView'
import {
  catalogSourceDescription,
  catalogStatusDescription,
  defaultProviderLabel,
  defaultValueDescription,
  discoveryStatusBody,
  discoveryStatusIcon,
  discoveryStatusTitle,
  effectiveCommand,
  formatCheckedAt,
  providerCatalogSnapshot,
  providerStateClass,
  providerStateLabel,
  reasoningLabel,
  sanitizedDiscoveryRecovery,
  sanitizedProviderReason,
  originDetail,
} from './SettingsViewSupport'

export function SettingsView({
  busyAction,
  providerStatus,
  settingsDraft,
  settingsDirty,
  settingsSaveState,
  settingsSaveError,
  settingsWritePending = false,
  providerDiscoveryState,
  theme,
  updateSettingsDraft,
  setTheme,
  onSaveSettings,
  onDiscardSettings,
  onRefreshProviderStatus,
  onBack,
}: {
  busyAction: BusyAction | null
  providerStatus: ProviderStatus | null
  settingsDraft: AppSettings | null
  settingsDirty: boolean
  settingsSaveState: SettingsSaveState
  settingsSaveError?: string | null
  settingsWritePending?: boolean
  providerDiscoveryState: ProviderDiscoveryUiState
  theme: ThemePreference
  updateSettingsDraft: (patch: Partial<AppSettings>) => void
  setTheme: (theme: ThemePreference) => void
  onSaveSettings: () => Promise<unknown>
  onDiscardSettings: () => void
  onRefreshProviderStatus: () => Promise<void>
  onBack: () => void
}) {
  const [applicationLogsVersion, setApplicationLogsVersion] = useState(0)
  const providerOptions = providerStatus?.providers ?? []
  const providerStatusLoaded = providerStatus !== null
  const availableProviderOptions = providerOptions.filter((provider) => provider.available)
  const defaultProvider = settingsDraft?.selectedAiProvider ?? 'codex_cli'
  const defaultProviderStatus = providerOptions.find((provider) => provider.id === defaultProvider) ?? null
  const defaultProviderAvailable = defaultProviderStatus?.available === true
  const defaultProviderUnavailable = providerStatusLoaded && !defaultProviderAvailable
  const providerSelectDisabled = providerStatusLoaded && availableProviderOptions.length === 0
  const aiDefaultControlsDisabled = providerStatusLoaded && !defaultProviderAvailable
  const defaultModel = settingsDraft ? modelForProvider(settingsDraft, defaultProvider) : 'default'
  const reasoningEffort = settingsDraft?.selectedAiReasoningEffortsByProvider?.[defaultProvider] ?? ''
  const catalog = providerCatalogSnapshot(defaultProviderStatus)
  const modelOptions = defaultProviderStatus?.models ?? []
  const reasoningOptions = reasoningEffortsFor(defaultProviderStatus)
  const effective = settingsDraft ? effectiveSelection(settingsDraft, defaultProviderStatus) : null
  const snapshot = defaultProviderStatus?.defaultSnapshot ?? null

  function updateDefaultProvider(provider: AiProvider) {
    if (!settingsDraft) return
    if (providerStatusLoaded && !availableProviderOptions.some((option) => option.id === provider)) return
    const model = modelOverrideForProvider(settingsDraft, provider)
    updateSettingsDraft({
      selectedAiProvider: provider,
      selectedAiModel: model,
    })
  }

  function updateDefaultModel(model: string) {
    if (!settingsDraft) return
    if (aiDefaultControlsDisabled) return
    const override = model === 'default' ? null : model
    updateSettingsDraft({
      selectedAiModel: override,
      selectedAiModelsByProvider: {
        ...providerModelDefaults(),
        ...settingsDraft.selectedAiModelsByProvider,
        [defaultProvider]: override,
      },
    })
  }

  function updateReasoningEffort(value: string) {
    if (!settingsDraft) return
    if (aiDefaultControlsDisabled) return
    updateSettingsDraft({
      selectedAiReasoningEffortsByProvider: {
        ...providerReasoningDefaults(),
        ...settingsDraft.selectedAiReasoningEffortsByProvider,
        [defaultProvider]: value || null,
      },
    })
  }

  return (
    <section className="settings-view">
      <header className="collection-header">
        <div className="settings-title-group">
          <ActionButton variant="secondary" className="settings-back-button" type="button" onClick={onBack}>
            <ArrowLeft size={15} />
            Back
          </ActionButton>
          <div>
            <p className="eyebrow">Settings</p>
            <h1>Preferences</h1>
          </div>
        </div>
        <div className="settings-header-actions">
          {settingsDirty ? (
            <ActionButton variant="destructive-quiet" icon={RotateCcw} disabled={busyAction !== null || settingsWritePending} onClick={() => {
              setApplicationLogsVersion((version) => version + 1)
              onDiscardSettings()
            }}>
              Discard changes
            </ActionButton>
          ) : null}
          <SaveSettingsButton
            label="Save settings"
            busyAction={busyAction}
            disabled={!settingsDraft || !settingsDirty || busyAction !== null || settingsWritePending}
            state={settingsSaveState}
            error={settingsSaveError}
            onSave={onSaveSettings}
          />
        </div>
      </header>

      <div className="settings-grid">
        {settingsDraft ? (
          <section className="wide-setting ai-execution-settings" id="ai-execution-settings" tabIndex={-1}>
            <div className="settings-section-heading">
              <div>
                <p className="eyebrow">AI</p>
                <h2>Generation defaults</h2>
              </div>
              <ActionButton variant="secondary" type="button" aria-label="Refresh CLI configuration" disabled={busyAction !== null} onClick={() => void onRefreshProviderStatus()}>
                {providerDiscoveryState === 'refreshing' ? <Loader2 className="spin" size={14} /> : <RefreshCw size={14} />}
                Refresh
              </ActionButton>
            </div>

            <div className="ai-execution-grid" role="group" aria-label="AI execution choices">
              <div className="ai-choice-card">
                <Field className="ai-choice-control" label={(
                  <span className="ai-choice-heading">
                    <span className="ai-choice-icon"><ProviderGlyph provider={defaultProvider} /></span>
                    <span>
                      <strong>Provider</strong>
                      <small>CLI runtime</small>
                    </span>
                  </span>
                )}>
                  <select
                    aria-label="Default AI provider"
                    value={defaultProvider}
                    disabled={providerSelectDisabled}
                    onChange={(event) => updateDefaultProvider(event.target.value as AiProvider)}
                  >
                    {!providerStatusLoaded ? <option value={defaultProvider}>{defaultProviderLabel(defaultProvider)}</option> : null}
                    {defaultProviderUnavailable ? (
                      <option value={defaultProvider} disabled>
                        {defaultProviderLabel(defaultProvider, defaultProviderStatus)} (unavailable)
                      </option>
                    ) : null}
                    {availableProviderOptions.map((provider) => (
                      <option key={provider.id} value={provider.id}>
                        {provider.label}
                      </option>
                    ))}
                  </select>
                </Field>
                <p className="ai-choice-note">
                  <span className={`status-dot ${providerStateClass(defaultProviderStatus?.status)}`} />
                  {defaultProviderStatus ? providerStateLabel(defaultProviderStatus.status) : 'Checking availability'}
                </p>
              </div>

              <div className="ai-choice-card">
                <ModelCombobox
                  models={modelOptions}
                  value={defaultModel}
                  disabled={aiDefaultControlsDisabled}
                  describedBy="model-default-description model-catalog-description"
                  providerLabel={defaultProviderLabel(defaultProvider, defaultProviderStatus)}
                  resolvedDefaultModel={snapshot?.model.value ?? null}
                  resolvedDefaultOrigin={originSummary(snapshot?.model.origin ?? null)}
                  catalogChecked={catalogSelectorEnabled(defaultProviderStatus, providerStatus?.catalogRollout ?? null) && (catalog?.state === 'fresh' || catalog?.state === 'stale')}
                  onChange={updateDefaultModel}
                />
                <p className="field-description" id="model-default-description">
                  {defaultValueDescription('model', defaultModel !== 'default', snapshot, providerDiscoveryState)}
                </p>
                <p className="field-description" id="model-catalog-description">
                  {catalogStatusDescription(defaultProviderStatus, catalog, providerStatus?.catalogRollout ?? null)}
                </p>
                {modelOverrideForProvider(settingsDraft, defaultProvider) ? (
                  <ActionButton variant="quiet" type="button" disabled={!settingsDraft || aiDefaultControlsDisabled} onClick={() => updateDefaultModel('default')}><RotateCcw size={12} /> Reset to CLI default</ActionButton>
                ) : null}
              </div>

              <div className="ai-choice-card">
                <Field className="ai-choice-control" label={(
                  <span className="ai-choice-heading">
                    <span className="ai-choice-icon"><BrainCircuit size={17} /></span>
                    <span>
                      <strong>Reasoning</strong>
                      <small>Thinking depth</small>
                    </span>
                  </span>
                )}>
                  <select
                    aria-label="Reasoning"
                    aria-describedby="reasoning-default-description"
                    value={reasoningEffort}
                    disabled={aiDefaultControlsDisabled}
                    onChange={(event) => updateReasoningEffort(event.target.value)}
                  >
                    <option value="">{snapshot?.reasoningEffort.value
                      ? `CLI default · ${snapshot.reasoningEffort.value}`
                      : 'CLI default'}</option>
                    <option value="model-recommended">Model recommendation</option>
                    {reasoningOptions.map((effort) => (
                      <option key={effort} value={effort}>
                        {reasoningLabel(effort)}
                      </option>
                    ))}
                  </select>
                </Field>
                <p className="field-description" id="reasoning-default-description">
                  {defaultValueDescription('reasoning', Boolean(reasoningEffort), snapshot, providerDiscoveryState)}
                </p>
                {reasoningEffort ? (
                  <ActionButton variant="quiet" type="button" disabled={!settingsDraft || aiDefaultControlsDisabled} onClick={() => updateReasoningEffort('')}><RotateCcw size={12} /> Reset to CLI default</ActionButton>
                ) : null}
              </div>
            </div>

            {defaultProviderUnavailable && defaultProviderStatus ? <p className="inline-message blocking" role="alert">{sanitizedProviderReason(defaultProviderStatus)}</p> : null}
            {settingsWritePending ? <p className="inline-message advisory" role="status">Saving model preference… Wait before saving settings.</p> : null}
            {effective?.warning ? <p className="inline-message blocking" role="alert">{effective.warning}</p> : null}
            {snapshot?.warnings.map((warning) => (
              <p className={`inline-message ${warning.severity}`} key={warning.code} role={warning.severity === 'blocking' ? 'alert' : 'status'}>{warning.message}</p>
            ))}
            {providerDiscoveryState === 'stale' || providerDiscoveryState === 'error' || snapshot?.error ? (
              <p className="inline-message advisory" role="status">{discoveryStatusTitle(providerDiscoveryState, snapshot?.state)}. {discoveryStatusBody(providerDiscoveryState, snapshot)} {snapshot?.error && snapshot.state === 'stale' ? sanitizedDiscoveryRecovery(snapshot.error.code, defaultProviderStatus?.label ?? 'the CLI') : null}</p>
            ) : null}
            <details className="cli-details">
              <summary><ChevronRight className="disclosure-chevron" size={14} aria-hidden="true" />Execution diagnostics</summary>
              <div className={`execution-overview ${providerDiscoveryState}`} role="status" aria-live="polite">
                <div className="execution-status-row">
                  <span className="execution-status-icon">{discoveryStatusIcon(providerDiscoveryState)}</span>
                  <div>
                    <span>CLI status</span>
                    <strong>{discoveryStatusTitle(providerDiscoveryState, snapshot?.state)}</strong>
                  </div>
                  <p>{discoveryStatusBody(providerDiscoveryState, snapshot)}</p>
                </div>

                {effective ? (
                  <div className="execution-run-preview" aria-label={settingsDirty ? 'Preview if saved' : 'Next run'}>
                    <div className="execution-run-heading">
                      <span>{settingsDirty ? 'Preview if saved' : 'Next run'}</span>
                      <strong>{defaultProviderLabel(defaultProvider, defaultProviderStatus)}</strong>
                    </div>
                    <div className="execution-value-list">
                      <span className="execution-value">
                        <Cpu size={16} />
                        <span><small>Model</small><strong>{effective.model}</strong></span>
                      </span>
                      <span className="execution-value">
                        <BrainCircuit size={16} />
                        <span><small>Reasoning</small><strong>{effective.reasoning ?? 'CLI default'}</strong></span>
                      </span>
                    </div>
                    <p>{effective.runtimeSummary}</p>
                  </div>
                ) : null}
              </div>

              {snapshot ? (
                <div>
                  <dl>
                    <div><dt>CLI version</dt><dd>{snapshot.cliVersion ?? 'Not reported'}</dd></div>
                    <div><dt>Resolution scope</dt><dd>{snapshot.resolutionScope.label}</dd></div>
                    <div><dt>Checked</dt><dd>{formatCheckedAt(snapshot.checkedAt)}</dd></div>
                    <div><dt>Model source</dt><dd>{originDetail(snapshot.model.origin)}</dd></div>
                    <div><dt>Reasoning source</dt><dd>{originDetail(snapshot.reasoningEffort.origin)}</dd></div>
                    {catalog ? <div><dt>Model catalog</dt><dd>{catalogSourceDescription(catalog.source)} · {formatCheckedAt(catalog.checkedAt)}</dd></div> : null}
                  </dl>
                  {snapshot.error ? <p>{sanitizedDiscoveryRecovery(snapshot.error.code, defaultProviderStatus?.label ?? 'the CLI')}</p> : null}
                  <code>{effective ? effectiveCommand(defaultProvider, effective.modelOverride ?? 'default', effective.reasoningOverride) : ''}</code>
                </div>
              ) : null}
            </details>
          </section>
        ) : null}

        <section id="appearance-settings">
          <h2>Appearance</h2>
          <p className="settings-note">Applies immediately.</p>
          <ThemeToggle theme={theme} onThemeChange={setTheme} />
        </section>

        <section id="provider-readiness-settings">
          <div className="settings-section-heading">
            <h2>Provider readiness</h2>
          </div>
          <div className="provider-lines">
            {providerStatus?.providers.map((provider) => (
              <article key={provider.id}>
                <ProviderGlyph provider={provider.id} />
                <div>
                  <div className="provider-line-heading">
                    <strong>{provider.label}</strong>
                    <span>{providerStateLabel(provider.status)}</span>
                  </div>
                  <p>{sanitizedProviderReason(provider)}</p>
                </div>
                <span
                  className={`status-dot ${providerStateClass(provider.status)}`}
                  role="img"
                  aria-label={`${provider.label}: ${providerStateLabel(provider.status)}`}
                />
              </article>
            ))}
          </div>
        </section>

        {settingsDraft ? (
          <section className="wide-setting" id="instructions-settings">
            <h2 id="global-ai-instructions-label">Global AI instructions</h2>
            <p className="settings-note" id="global-ai-instructions-note">
              Shared instructions for summaries, Findings, and Test cases. Output formatting belongs in the templates below.
            </p>
            <textarea
              aria-describedby="global-ai-instructions-note"
              aria-labelledby="global-ai-instructions-label"
              value={settingsDraft.generationSystemPrompt}
              onChange={(event) => updateSettingsDraft({ generationSystemPrompt: event.target.value })}
            />
          </section>
        ) : null}

        {settingsDraft ? <GenerationReadSourcesSetting settingsDraft={settingsDraft} updateSettingsDraft={updateSettingsDraft} codexAvailable={providerOptions.some((provider) => provider.id === 'codex_cli' && provider.available)} /> : null}

        {settingsDraft ? <JiraSettings settings={settingsDraft} update={updateSettingsDraft} /> : null}

        {settingsDraft ? <ApplicationLogsSettings key={applicationLogsVersion} sources={settingsDraft.applicationLogSources ?? []}
          subscription={settingsDraft.applicationLogSubscription}
          onSubscriptionChange={(applicationLogSubscription) => updateSettingsDraft({ applicationLogSubscription })}
          askAiEnabled={settingsDraft.askAiApplicationLogs}
          onAskAiChange={(askAiApplicationLogs) => updateSettingsDraft({ askAiApplicationLogs })}
          onChange={(applicationLogSources) => updateSettingsDraft({ applicationLogSources })} /> : null}

        <section className="wide-setting advanced-setting" id="template-settings">
          <details>
            <summary><ChevronRight className="disclosure-chevron" size={14} aria-hidden="true" />Output templates</summary>
            <TemplatesView settingsDraft={settingsDraft} updateSettingsDraft={updateSettingsDraft} />
          </details>
        </section>
      </div>
    </section>
  )
}
