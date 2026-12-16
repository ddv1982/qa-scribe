import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const artifacts = process.env.QA_SCRIBE_E2E_ARTIFACTS
assert.ok(artifacts, 'QA_SCRIBE_E2E_ARTIFACTS must name the isolated evidence directory')
mkdirSync(artifacts, { recursive: true })
const title = 'E2E Session sheet'
const charter = 'Explore guest checkout to find payment failures'
const reference = 'SHOP-42'
const debrief = 'PayPal covered; card payments left'
const row = '[aria-label="Edit Session sheet"]'
const evidence = []

function save(stage, value) {
  evidence.push({ stage, ...value })
  writeFileSync(join(artifacts, 'session-sheet.json'), JSON.stringify(evidence, null, 2))
}

async function click(selector) {
  const element = await $(selector)
  await element.waitForClickable()
  await element.click()
}

/** A control inside the open dialog, found by the text of its wrapping label. */
const labelled = (label, control) => `//dialog[@open]//label[span[normalize-space()="${label}"]]//${control}`
const dialogButton = (label) => `//dialog[@open]//button[normalize-space()="${label}"]`

async function typeInto(selector, text) {
  await click(selector)
  await (await $(selector)).setValue(text)
  await browser.waitUntil(async () => (await $(selector).getValue()) === text, { timeoutMsg: `${selector} did not take ${text}` })
}

async function openSheet(selector) {
  await click(selector)
  await $('dialog[open]').waitForDisplayed()
  assert.equal(await $('dialog[open] h2').getText(), 'Session sheet')
}

async function saveSheet() {
  await click(dialogButton('Save'))
  await $('dialog[open]').waitForExist({ reverse: true, timeoutMsg: 'the Session sheet stayed open after Save' })
}

async function storedSession() {
  const sessions = await browser.tauri.execute(({ core }) => core.invoke('list_sessions'))
  return sessions.find((session) => session.title === title)
}

describe('Session sheet in the built native application', () => {
  it('adds a charter, timebox and reference, then a debrief, and keeps them', async function () {
    await click('button=New Session')
    const titleField = await $('[aria-label="Session title"]')
    await titleField.waitForDisplayed()
    await titleField.setValue(title)
    await browser.waitUntil(async () => Boolean(await storedSession()), { timeoutMsg: 'the Session title did not autosave' })

    // An empty sheet adds nothing to the Note but the header button.
    assert.equal(await $(row).isExisting(), false)
    await browser.saveScreenshot(join(artifacts, 'empty-sheet.png'))

    await openSheet('button[aria-label="Session sheet"]')
    assert.equal(await browser.execute(() => document.activeElement?.getAttribute('aria-label')), 'Charter')
    await typeInto('dialog[open] textarea[aria-label="Charter"]', charter)
    await typeInto(labelled('Timebox (minutes)', 'input'), '45')
    await typeInto(labelled('Ticket or reference', 'input'), reference)
    await browser.saveScreenshot(join(artifacts, 'sheet-dialog.png'))
    await saveSheet()

    await $(row).waitForDisplayed()
    const planned = await $(row).getText()
    assert.match(planned, new RegExp(charter))
    assert.match(planned, /45 min/)
    assert.match(planned, new RegExp(reference))
    assert.doesNotMatch(planned, /Debriefed/)
    const afterPlan = await storedSession()
    assert.equal(afterPlan.objectiveNotes, charter)
    assert.equal(afterPlan.relatedReference, reference)
    assert.equal(afterPlan.timeboxMinutes, 45)
    assert.equal(afterPlan.debriefNotes, null)
    save('planned', { row: planned, session: afterPlan })
    await browser.saveScreenshot(join(artifacts, 'sheet-row.png'))

    await openSheet(row)
    assert.equal(await $('dialog[open] textarea[aria-label="Charter"]').getValue(), charter)
    await typeInto(labelled('Debrief notes', 'textarea'), debrief)
    await typeInto(labelled('Testing %', 'input'), '60')
    await typeInto(labelled('Bug investigation %', 'input'), '25')
    await typeInto(labelled('Setup %', 'input'), '15')
    await saveSheet()

    await browser.waitUntil(async () => /Debriefed/.test(await $(row).getText()), { timeoutMsg: 'the row did not show Debriefed' })
    const afterDebrief = await storedSession()
    assert.equal(afterDebrief.debriefNotes, debrief)
    assert.deepEqual([afterDebrief.testingPercent, afterDebrief.bugPercent, afterDebrief.setupPercent], [60, 25, 15])

    // The sheet is stored, not held in view state: leave the Note and come back.
    await click('[role="tab"]*=Findings')
    await $(row).waitForExist({ reverse: true })
    await click('[role="tab"]*=Note')
    await $(row).waitForDisplayed()
    const reread = await $(row).getText()
    for (const expected of [charter, '45 min', reference, 'Debriefed']) assert.ok(reread.includes(expected), `${expected} missing from ${reread}`)
    save('debriefed', { row: reread, session: afterDebrief })
    await browser.saveScreenshot(join(artifacts, 'sheet-row-debriefed.png'))
  }).timeout(120_000)

  it('lists acceptance criteria and shows which ones the saved test cases cover', async function () {
    const coverage = '.coverage-line'
    const coverageText = async () => (await $(coverage)).getText()

    await openSheet(row)
    // The second criterion is typed without an id; Save numbers it.
    await typeInto('dialog[open] textarea[aria-label="Acceptance criteria"]', 'AC-1 Empty street shows an error\nPostcode is validated')
    await saveSheet()
    await browser.waitUntil(async () => /2 criteria/.test(await $(row).getText()), { timeoutMsg: 'the row did not count 2 criteria' })
    const withCriteria = await storedSession()
    assert.equal(withCriteria.acceptanceCriteria, 'AC-1 Empty street shows an error\nAC-2 Postcode is validated')

    // Only the Test cases tab shows coverage.
    await click('[role="tab"]*=Findings')
    await browser.waitUntil(() => browser.execute(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent.includes('Findings')),
      { timeoutMsg: 'the Findings tab did not open' })
    assert.equal(await $(coverage).isExisting(), false)
    await click('[role="tab"]*=Test cases')
    await $(coverage).waitForDisplayed()
    assert.equal(await coverageText(), '0 of 2 criteria covered. Not covered: AC-1, AC-2')

    // A saved test case that names AC-1 covers it.
    await click('button=Create test cases')
    await typeInto('[aria-label="Test case title"]', 'Street error, covers AC-1')
    await click('button=Save test cases')
    await $('button=Edit').waitForDisplayed()
    await browser.waitUntil(async () => (await coverageText()) === '1 of 2 criteria covered. Not covered: AC-2', {
      timeoutMsg: 'the coverage line did not count the saved test case',
    })
    assert.equal(await $(`${coverage} span[title]`).getAttribute('title'), 'Postcode is validated')
    save('coverage', { line: await coverageText(), session: withCriteria })
    await browser.saveScreenshot(join(artifacts, 'coverage-line.png'))
  }).timeout(120_000)
})

describe('Jira story review in the built app', () => {
  it('imports verified criteria, generates offline and flags a stale case on refresh', async () => {
    await click('button=Settings')
    await click('//*[@id="generation-read-sources-settings"]//label[contains(., "Jira issues")]/input')
    await click('//*[@id="generation-read-sources-settings"]//label[contains(., "Confluence pages")]/input')
    const prompt = await $('//label[span[normalize-space()="Jira extraction instructions"]]/textarea')
    await click('//summary[normalize-space()="Jira story requirements"]')
    await click('//label[contains(., "Referenced Confluence pages")]/input')
    await prompt.scrollIntoView({ block: 'center' })
    assert.match(await prompt.getValue(), /observable result/)
    await browser.saveScreenshot(join(artifacts, 'jira-settings.png'))
    await click('button=Save settings')
    await browser.waitUntil(async () => (await browser.tauri.execute(({ core }) => core.invoke('get_settings'))).generationReadSources.includes('jira'))
    await click('button=Back')
    const sessionsBefore = (await browser.tauri.execute(({ core }) => core.invoke('list_sessions'))).length
    await click('button=New Session')
    await browser.waitUntil(async () => (await browser.tauri.execute(({ core }) => core.invoke('list_sessions'))).length === sessionsBefore + 1,
      { timeout: 10_000, timeoutMsg: 'New Session was not created' })
    await browser.waitUntil(async () => {
      const input = await $('[aria-label="Session title"]')
      return await input.isDisplayed() && (await input.getValue()).startsWith('Untitled session')
    }, { timeout: 10_000, timeoutMsg: 'New Session title input did not switch' })
    await click('[role="tab"]*=Note')
    await openSheet('button[aria-label="Session sheet"]')
    await typeInto(labelled('Ticket or reference', 'input'), 'SHOP-412')
    await click(dialogButton('Import Jira story'))
    await click(dialogButton('Extract requirements'))
    await $('//dialog[@open]//h2[contains(., "SHOP-412")]').waitForDisplayed()
    await click('.jira-review .jira-sources summary')
    await $('.jira-review [aria-label="Retry Recovery policy"]').waitForDisplayed()
    assert.match(await $('.jira-review .jira-sources').getText(), /1 partial.*1 missing/)
    await browser.saveScreenshot(join(artifacts, 'jira-coverage.png'))
    await click('.jira-review [aria-label="Retry Recovery policy"]')
    await $('//dialog[@open]//p[normalize-space()="Notify the account owner."]').waitForExist()
    await $('.jira-review [aria-label="Retry Recovery policy"]').waitForExist({ reverse: true })
    await browser.saveScreenshot(join(artifacts, 'jira-review.png'))
    const text = await $('dialog[open]').getText()
    assert.match(text, /Should sessions be revoked/)
    await click(dialogButton('Apply & prepare tests'))
    await click('button=Generate test cases')
    await browser.waitUntil(async () => (await $('.coverage-line').getText()).includes('1 criterion covered'))
    await click('[role="tab"]*=Note')
    await $('.jira-note').waitForDisplayed()
    assert.equal(await $('[aria-label="Session title"]').getValue(), 'SHOP-412 · Reset a password')
    assert.match(await $('.jira-note').getText(), /Expire links after 15 minutes/)
    await click('//section[contains(@class, "jira-note")]//summary[contains(., "SHOP-412 · description")]')
    await $('.jira-note .jira-citation[open] a').waitForDisplayed()
    assert.equal(await $('.jira-note .jira-citation[open] a').getAttribute('href'), 'https://shop.atlassian.net/browse/SHOP-412')
    await browser.saveScreenshot(join(artifacts, 'jira-note.png'))
    await openSheet(row)
    await click(dialogButton('Update from Jira'))
    await click(dialogButton('Extract requirements'))
    await $('//dialog[@open]//h2[contains(., "SHOP-412")]').waitForDisplayed()
    const decision = await $('dialog[open] select')
    assert.match(await $('dialog[open]').getText(), /30 minutes/)
    await browser.execute(node => {
      node.value = 'use'
      node.dispatchEvent(new Event('change', { bubbles: true }))
    }, decision)
    await $(labelled('Wording for AC-1', 'textarea')).waitForDisplayed()
    await browser.saveScreenshot(join(artifacts, 'jira-decision.png'))
    await click(dialogButton('Apply to Note'))
    await $('dialog[open]').waitForExist({ reverse: true })
    const updatedNote = await $('.jira-note').getText()
    assert.match(updatedNote, /Expire links after 30 minutes/)
    assert.doesNotMatch(updatedNote, /Expire links after 15 minutes/)
    await click('[role="tab"]*=Test cases')
    const line = await $('.coverage-line').getText()
    assert.match(line, /Review test cases after Jira changes/)
    assert.match(line, /Not covered: AC-2/)
    await browser.saveScreenshot(join(artifacts, 'jira-refreshed.png'))
  }).timeout(60_000)
})
