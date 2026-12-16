/** The inline generation setup of a new draft in Generate mode. */
export const creationGenerateSetup = '.creation-composer .creation-generate'

/** Opens a new draft of this kind, if none is open, and switches it to Generate. Returns the switch option. */
export async function openCreationAi(kind) {
  const label = kind === 'finding' ? 'Create finding' : 'Create test cases'
  const composerSelector = `.creation-composer[aria-label="${kind === 'finding' ? 'New finding' : 'New test cases'}"]`
  let clicked = false
  await browser.waitUntil(async () => {
    if (await $(composerSelector).isExisting()) return true
    if (clicked) return false
    const create = await $(`button=${label}`)
    if (!await create.isClickable()) return false
    try {
      await create.click()
      clicked = true
    } catch {
      // Button can unmount while an earlier click finishes opening the composer.
    }
    return await $(composerSelector).isExisting()
  }, { timeout: 10_000, timeoutMsg: `Creation composer for ${kind} did not open` })
  const option = await (await $('[role="group"][aria-label="How to create"]')).$('button=Generate')
  await option.waitForClickable()
  if (await option.getAttribute('aria-pressed') !== 'true') await option.click()
  await $(creationGenerateSetup).waitForDisplayed()
  return option
}

/** Switches the open draft back to Write, where its fields are as they were left. */
export async function returnToWrite() {
  const option = await (await $('[role="group"][aria-label="How to create"]')).$('button=Write')
  await option.waitForClickable()
  await option.click()
  await $(creationGenerateSetup).waitForExist({ reverse: true })
}

/** Clicks Generate mode's primary action, "Generate test cases" or "Generate finding". */
export async function confirmCreationAi() {
  const action = await (await $('.creation-composer .record-actions')).$('./button[normalize-space()="Generate test cases" or normalize-space()="Generate finding"]')
  await action.waitForClickable()
  await action.click()
  return action
}
