import { describe, expect, it } from 'vitest'
import { providerModelDescriptorFixture, providerStatusFixture, settingsFixture } from '../test/fixtures'
import { catalogSelectorEnabled } from './catalog'
import { effectiveSelection, modelForProvider, reasoningOverrideForProvider } from './defaults'
import { customModelCatalogAdvisory } from './modelAdvisories'

describe('catalogSelectorEnabled', () => {
  it('shows each provider catalog by the same rule as the backend', () => {
    const rollouts = ['disabled', 'diagnostics', 'selector'] as const
    const enabled = (id: string) => rollouts.map((rollout) => catalogSelectorEnabled({ id }, rollout))
    expect(enabled('codex_cli')).toEqual([true, true, true])
    expect(enabled('claude_code')).toEqual([false, true, true])
    expect(enabled('copilot_cli')).toEqual([false, false, true])
    expect(catalogSelectorEnabled(null, 'selector')).toBe(false)
  })
})

describe('effectiveSelection', () => {
  it('inherits visible CLI defaults when overrides are empty', () => {
    const provider = providerStatusFixture().providers[0]

    expect(effectiveSelection(settingsFixture(), provider)).toEqual(expect.objectContaining({
      model: 'gpt-5.5',
      reasoning: 'medium',
      delegatesModel: true,
      delegatesReasoning: true,
      warning: null,
    }))
  })

  it('does not turn a discovered CLI reasoning default into a QA Scribe override', () => {
    const settings = settingsFixture()

    expect(effectiveSelection(settings, providerStatusFixture().providers[0]).reasoning).toBe('medium')
    expect(reasoningOverrideForProvider(settings, 'codex_cli')).toBeNull()
  })

  it('keeps model and reasoning overrides independent and warns on incompatibility', () => {
    const provider = providerStatusFixture().providers[0]
    provider.models.push(providerModelDescriptorFixture({
      id: 'custom-model',
      label: 'Custom model',
      source: 'detected',
      isDefault: false,
      reasoningEfforts: ['low'],
      defaultReasoningEffort: 'low',
    }))
    const settings = settingsFixture({
      selectedAiModel: 'custom-model',
      selectedAiModelsByProvider: { codex_cli: 'custom-model' },
    })

    expect(effectiveSelection(settings, provider)).toEqual(expect.objectContaining({
      model: 'custom-model',
      reasoning: 'medium',
      delegatesModel: false,
      delegatesReasoning: true,
      warning: 'Reasoning “medium” is not advertised for custom-model. Choose a compatible value before generation.',
    }))
  })

  it('keeps an explicit null map selection at Default despite an old scalar mirror', () => {
    const settings = settingsFixture({ selectedAiProvider: 'codex_cli', selectedAiModel: 'old-explicit',
      selectedAiModelsByProvider: { claude_code: null, codex_cli: null, copilot_cli: null } })
    expect(modelForProvider(settings, 'codex_cli')).toBe('default')
  })
})

describe('customModelCatalogAdvisory', () => {
  it.each(['default', 'DEFAULT', 'auto', 'AUTO', '', '   ', 'known-model'])('keeps %j free of a catalog-absence advisory', value => {
    expect(customModelCatalogAdvisory([providerModelDescriptorFixture({ id: 'known-model' })], value, true)).toBeNull()
  })

  it('keeps catalog readiness and exact ID matching from the existing selector rule', () => {
    const models = [providerModelDescriptorFixture({ id: 'known-model' })]
    expect(customModelCatalogAdvisory(models, 'other-model', false)).toBeNull()
    expect(customModelCatalogAdvisory(models, 'KNOWN-MODEL', true)).toBe('Custom model “KNOWN-MODEL” is not in the current catalog. The CLI will validate it at run time.')
    expect(customModelCatalogAdvisory([], '  literal-model  ', true)).toBe('Custom model “literal-model” is not in the current catalog. The CLI will validate it at run time.')
  })
})
