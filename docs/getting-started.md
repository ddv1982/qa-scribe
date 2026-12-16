# Capture a test and report a Finding

Use QA Scribe to capture testing evidence, create a Finding or test cases, and copy useful output into your reporting tool. This task needs no AI account or developer tools.

## Install QA Scribe

Download an installer for your OS from [GitHub Releases](https://github.com/ddv1982/qa-scribe/releases).

- On macOS, open the `.dmg` and drag QA Scribe into Applications. Choose `aarch64` for Apple Silicon or `x64` for Intel.
- On Linux, install the `.deb` or `.rpm` with your package manager, or mark the `.AppImage` executable and run it. Use a distribution compatible with the release's requirements.

Debian and Ubuntu users can also use the [signed APT repository instructions](../README.md#install).
Open QA Scribe after installation. A fresh library offers **Start a Session** and **Explore an example**. The example is a read-only preview with a synthetic screenshot. It saves nothing and requests no AI.

## Record one checkout check

Use a test shop you have permission to test. Check what happens when you try to submit checkout with a required postcode missing. If your product has a different form, choose a comparable required field.

1. Choose **Start a Session**. A blank Session opens in **Note**.
2. Replace the Session title with `Checkout required postcode`.
3. Write the environment, the steps you tried, and what happened in Note. For example, `Test build, laptop browser. Left postcode empty and chose Place order. A postcode message appeared and no order was created.` Record your actual result.
4. Paste a screenshot into Note, or choose **Upload image** in the formatting toolbar. Check that the screenshot appears. Use test data and exclude personal details.
5. Choose **Create finding**. **New finding** opens as a local, unsaved draft with shared document sections. Opening it saves no blank record and makes no AI request.
6. Give the Finding a title. Describe the steps, expected behavior, actual behavior, and impact. A Finding can record a passed check as well as a bug.
7. Choose **Save finding**. Check that your saved Finding appears in the Session's **Findings** tab.

To work session-based, choose **Session sheet**, the clipboard button beside **Copy**, and state a **Charter**, a ticket or reference, and a **Timebox** in minutes. When you finish, add a **Debrief**: what you covered, what is left, and how your time split across testing, bug investigation and setup. Every field is optional. A filled sheet shows as one line under the Session title; select it to edit the sheet. **Summarize** reads the sheet, so a summary can report against the charter.

To [prepare a Jira story](ai-providers.md#prepare-a-jira-story-for-testing), enable **Jira issues** in Settings, then enter `/jira SHOP-412` on a new line in your Note and press Enter. Review the quotes and choose the requirements to apply. You can also use **Import Jira story** in the command palette.

List the **Acceptance criteria** you are testing in the sheet, one per line; lines without an id such as `AC-1` are numbered when you save. Test cases created with AI cite them in a `Covers:` line, and the **Test cases** tab shows which criteria no saved test case names yet, so write the id, such as `Covers: AC-1`, into a test case to link it.

For a reusable check, choose **Create test cases**, select **Output format**, fill in the starter sections, and choose **Save test cases**. Choose QA cases, Checklist, Gherkin, Charters, or Coverage outline. Empty sections are optional. Findings offer **Template** choices for Structured finding or Blank. If you change the format after writing, choose **Keep editing** to retain your body or **Apply format** to replace it. The title and finding details stay intact.

To run saved QA cases, Gherkin scenarios, or a checklist, open them in the Session's **Test cases** tab and choose **Start test run**. The test run is a copy of the test cases as they are now, so later edits to the draft do not change it. Mark each test case **Passed**, **Failed**, or **Blocked**, or press P, F, or B, and choose **Add result notes** to write what happened, format it with the Note toolbar, and paste or upload screenshots. Results and notes save as you work. **Back to test cases** returns to the draft, where the list under the title shows every test run of that draft, newest first, with its date and results; choose one to open it again. **Show all** lists test runs beyond the first five, and inside a test run the **Test run** switcher moves between them. **Copy report** copies the test run as plain text, with every test case's result, notes, and image count, ready to paste into a ticket or a chat. Use **Ask AI** on the test run to describe what happened across several cases, or choose **Ask AI about this case** to include that case's instructions. Review the suggested Results, rationale, and Result notes, then select **Update** for one row or **Apply all**. Suggested notes are appended to the existing notes. **Undo** restores a row's previous result and notes while the case still matches the update. For an out-of-date row, ask for a fresh suggestion. Ask AI can also answer questions about the run or use your AI CLI's configured tools to post results to Jira or Confluence. On a failed test case, **Create Finding** opens a new Finding with the test case's title, its content under Steps to reproduce and your formatted result notes and screenshots under Actual result; once you save it, the test case shows that Finding, and choosing it opens the Finding. When the Session has acceptance criteria, the coverage line above the test cases also names the criteria that a failed test case in the latest test run mentions, and the Note summary takes the latest results into account. Deleting the draft deletes its test runs.

To gather Azure evidence inside **Ask AI**, configure an Application Insights target and enable **Allow Ask AI to request application logs** in Settings. Ask Claude Code or Codex to check a time range for a test case. Review the full KQL, UTC range, and data sharing on the approval card. After approving the query, choose **Update** on the suggested row to attach the capture. **Undo** removes that attachment. Use **Add log evidence** to run a query locally without sharing the result with an AI provider.

Before leaving an authored draft, choose **Save draft**, **Discard draft**, or **Keep editing**. Cancelling an untouched draft saves no record. Notes autosave; save a new creation draft before quitting.

## Copy output into your reporting tool

1. Open the Finding and choose **Copy**. Paste into a disposable issue, document, or test record in your usual reporting tool.
2. Check the pasted title, steps, and formatting. Copy supplies formatted text and a plain-text alternative. The destination chooses which format it accepts.
3. If the Finding itself contains a screenshot, choose **Copy first screenshot**. Paste that image separately into the report. A screenshot in Note belongs to Note, so copy that screenshot from Note instead.
4. Add any remaining screenshots manually. Review the report before you submit it.

**Copy** uses the visible title and content, including unsaved edits in the editor. It does not save those edits. In a library, Copy uses the saved record. Images in copied text become references. Copy first screenshot copies only the first managed screenshot in that Note or record, and replaces the clipboard contents with the image.

QA Scribe does not submit the report for you. Your reporting tool may need a different paste target or format. Keep the original evidence until you have checked the result.

## Reopen your work

Notes and Session titles autosave. Wait for **Autosaved** before you quit. Findings and test cases have an explicit **Save** action.

1. Quit and reopen QA Scribe. An existing Session opens without the welcome preview.
2. Select your Session from **Sessions** in the sidebar, or use **Search Sessions** to find it. Use **Load All Sessions** when older Sessions are not loaded.
3. Open **Findings** or **Test cases**. Your saved output from every Session is also in the **Library**.
4. Press Ctrl+K (⌘K on macOS) to find a Session, test case, or finding by name, or to run a command.

If a save fails, keep the app open and retain your text before retrying. There is no trash or general undo for deletion.

## Find Help and optional AI

Choose **Help** beside Settings for the workflow, Copy behavior, provider setup, data locations, and feedback. You can also search for **Open Help** in Commands.

While either draft is open, the Session's Note shows read-only on the right, in place of the record list, so you can write from it and copy what you need. Close it for the full width; the draft header brings it back, and the choice is remembered. In a narrow window the Note starts closed and covers the draft while it is open.

For optional AI, follow [AI providers and Session Chat](ai-providers.md#set-up-one-provider). With a ready provider, the draft starts with a **Write** | **Generate** switch. **Generate** shows the generation choices in place of the draft fields and uses the saved Note shown beside the draft. **Generate test cases** or **Generate finding** saves one AI result and opens it for review, in place of what you wrote. If it fails or you cancel, switching back to **Write** shows your draft unchanged. Without a ready provider there is no switch: you write and Save.

Local data lives under `~/.local/share/io.github.ddv1982.qa-scribe` on Linux, or `$XDG_DATA_HOME/io.github.ddv1982.qa-scribe` when set. On macOS, use `~/Library/Application Support/io.github.ddv1982.qa-scribe`.

For a manual backup, quit QA Scribe and copy the whole app-data directory, including `qa-scribe.sqlite` and `attachments`. There is no in-app backup or restore workflow. Preserve a copy before attempting manual restoration. **Recover Session Note** handles specific interrupted AI or Chat updates, not deleted data.

To report a problem, use [New GitHub issue](https://github.com/ddv1982/qa-scribe/issues/new). Help also offers a selectable URL and **Copy feedback link**. That action copies only the URL for you to paste into your browser. It opens no browser and uploads nothing. Review your issue and remove private material before submitting it.

Contributor setup stays in the [development guide](development.md).
