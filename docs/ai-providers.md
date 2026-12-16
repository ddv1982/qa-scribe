# AI providers and Session Chat

[Back to the README](../README.md).

## Set up one provider

Complete [a first testing task](getting-started.md) without AI before you configure a provider. Ordinary Create finding and Create test cases need no account.

Install one CLI using its provider's maintained instructions. Sign in outside QA Scribe.

- **Claude Code.** Follow the [installation guide](https://code.claude.com/docs/en/overview). Check `claude --version`, run `claude auth login`, then check `claude auth status --json`. See the [CLI authentication commands](https://code.claude.com/docs/en/cli-reference).
- **Codex CLI.** Follow the [official OpenAI installation guide](https://learn.chatgpt.com/docs/codex/cli). Check `codex --version`, run `codex login`, then check `codex login status`. See the [login reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli#codex-login).
- **GitHub Copilot CLI.** Follow the [installation and authentication guide](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli). Check `copilot version`, start `copilot`, and enter `/login` when prompted. QA Scribe may also direct you to `copilot login` when authentication is required. Plain `gh copilot` help alone does not establish readiness.

Open **Settings** and choose **Refresh CLI configuration** after installation or sign-in. Check the provider status, then select a provider and model for the next request. Restart QA Scribe if a new CLI is not available in the desktop app's executable search path.

Installed means the CLI executable responds. Authenticated means the CLI has accepted local credentials. Ready means QA Scribe's current checks passed. Readiness does not guarantee account entitlement, quota, network availability, or success with a selected model.

Choose **Generate** at the top of a new Finding or test-case draft, choose **Summarize** on Note, or send a Chat message to request AI. Review the context before generation. A status refresh checks configuration and can run CLI probes, but does not request generated output. Opening Help or the synthetic example does not refresh providers.

## Source limits and recovery

Summary checks the entire projected Note before sending it. Summary allows 20,000 Note characters, Test cases 12,000 and Finding 10,000. The combined limits including the title and Session data are 40,000, 16,000 and 14,000 respectively. If the source exceeds a limit the app stops and tells you what to shorten. Existing test run reports have their own bounded summary.

After a Summary, **Undo generation** can restore the preceding Note even after reopening the Session, until the next Note edit. If you type while summarizing, the app keeps your authored version as a separate choice. Resolve that choice before starting another Summary. Undo restores the authored version.

## Create with optional AI

Choose **Create finding** or **Create test cases** from Note or the corresponding collection. Both open the same local, unsaved creation flow with shared starter sections. You can write and Save without a provider.

The draft shows the saved Note read-only on the right. That is the source generation uses.

When at least one provider is ready, a **Write** | **Generate** switch sits first in the row under the draft heading. **Write** is the draft itself, saved with **Save test cases** or **Save finding**. **Generate** replaces the draft fields with the generation choices: for test cases the output, depth, test design and what to include, and under **Execution details** the provider, model and reasoning. Generation never fills the draft. **Generate test cases** or **Generate finding** saves one AI result and opens it for review. If you wrote anything under **Write**, it is discarded when that succeeds and kept if it fails or you cancel; **Write** then shows it as you left it. A changed Note must be reviewed again before it can be used as the source. Generate stays disabled while there is nothing to generate from: an empty Note, except for test cases when the Session sheet lists acceptance criteria, which generation also uses. **Save draft** (Ctrl+S or ⌘S) only saves in **Write**. **Create test cases with AI** and **Create finding with AI** in Commands open the draft in **Generate**; they are available only while a provider is ready.

## Providers

AI generation is optional. Capture, persistence, manual review, Draft editing, and attachment handling work without AI configuration.

QA Scribe does not manage API keys. It checks local CLI readiness and only starts generation when the user explicitly chooses a ready provider and runs generation.

- Claude Code: checks `claude --version` and `claude auth status --json`, detects model aliases from `claude --help`, then runs `claude -p` with the prompt on stdin. When a non-default model is selected, qa-scribe passes `--model <model>`. AI action jobs use `--output-format stream-json --include-partial-messages` so the UI can show progress and partial output.
- Codex CLI: checks `codex --version` and `codex login status`, detects selectable models from `codex debug models`, then runs `codex exec --skip-git-repo-check -`. When a non-default model is selected, qa-scribe passes `--model <model>`. AI action jobs use `--json` so the UI can show progress and partial output.
- GitHub Copilot CLI: checks the real `copilot version` command. If the standalone CLI is not present, qa-scribe only treats `gh copilot` as ready when `gh copilot -- --help` confirms the Copilot CLI bridge is installed. Plain `gh copilot --help` does not mark Copilot ready.

Provider status can be ready, auth required, install required, or error. Provider model and reasoning choices are recorded on each AI Run, included in the provider prompt, and passed to provider CLIs where supported. Provider authentication remains the responsibility of the local CLI.

## Session Chat

Create or open a Session, then select **Ask AI** beside the Note. The conversation opens in the same panel style as Ask AI for Findings and test cases; the Note stays editable alongside it in a wide window. Close the panel to return to the Note in a narrow window. Notes keeps its own conversation, separate from record conversations. Chat uses the same detected, authenticated local provider and model selection as existing Note actions. Send messages explicitly, exchange testing details, and choose **Add conversation to note** when every turn is complete and the composer is empty.

Submission appends the role-labelled conversation to the primary Note, preserves its existing rich content, and closes the Ask AI panel. You can edit it, choose **Create test cases** or **Create finding** and then **Generate** at the top of the draft, or use **Summarize**. Submission itself makes no AI request.

Expand **Conversation options** for model selection, provider setup, usage details, or **Start new conversation**. Closing and reopening Notes Ask AI retains its current messages, unsent text, and images.

Paste a screenshot into **Message** with Ctrl+V or Cmd+V, or use the paperclip beside **Send** to choose images. Click a thumbnail to inspect it. Remove an image before sending with its remove button. You can send an image without text. Enter inserts a new line. Ctrl+Enter or Cmd+Enter sends the message.

Messages, images, unsent composer content, and mode are stored locally per Session. Completed turns and their images are replayed to the CLI on each request. Sending images transmits their pixels to the selected provider. Provider-native resume files are not required. Cancelled, failed, or interrupted latest turns can be retried explicitly without duplicating the user message. An earlier unresolved turn requires a new conversation. Starting one archives the old conversation locally. Adding the conversation to Note preserves its screenshots.

Chat text is bounded to 16 KiB per sent message, 128 KiB of transcript text, and 128 messages including unsuccessful turns. Each message accepts up to four images, 10 MiB per image and 20 MiB in total. Provider and replay limits can be lower. Use PNG, JPEG, WebP, or GIF. Image support also depends on the selected provider and model. Unsupported inputs produce an error instead of silently dropping images.

Image sends require confirmed model image support. QA Scribe uses catalog capabilities and documented Claude identities when the SDK omits that field. Copilot Chat image sends are currently unavailable. Choose a compatible provider or start a new text-only conversation. A rejected image send keeps the composer intact.

For turns that include images, QA Scribe omits raw provider errors and stderr to keep image data out of diagnostics. Setup and input-validation errors remain specific.

If submission succeeds but its response or Note reload fails, the Note is write-protected until **Recover Session Note** safely reads its canonical state. Authentication remains in the existing CLIs. QA Scribe does not add direct provider APIs or store API keys.

Chat can use tools and connectors already configured in Claude Code, Codex CLI, or GitHub Copilot CLI, subject to that provider's permissions. For example, a configured Jira connector can retrieve a user story on request. **Approve once** (or **Approve this request**) and **Deny** apply only to the current call.

**Approve all for this response** appears on the first eligible connector read. In Settings → Generate may read, enable the sources you want to make eligible. The button approves the current read and eligible queued or later reads across those sources until this response ends. Expand the active status for the last 32 approved tool names. **Stop automatic approvals** returns to individual prompts without cancelling the response. A retry or new message needs fresh consent. No grant or approval history is written to the database.

Claude Code can use recognized Atlassian and Microsoft 365 read tools. With Codex, QA Scribe checks sign-in and the reserved server name before supplying its scoped Atlassian configuration for this run. Unknown tools or arguments, shell commands, writes and application log queries never inherit this approval. Copilot currently provides display metadata without a verified tool identity, so its requests require individual decisions. Provider rules can independently allow or deny tools before they reach QA Scribe.

Existing CLI deny rules and managed policies remain authoritative. **Suggest edit** uses the current document and chat context with tools disabled. User-scoped CLI configuration is inherited in neutral execution directories; project-local configuration is not loaded from the app's launch directory. Authentication and connector setup remain CLI-owned. Tool access does not automatically submit or modify the Session Note.

Chat uses Claude's bidirectional stream-json control protocol, Codex app-server stdio, and Copilot's ACP stdio interface. Unsupported permission request schemas fail visibly rather than being auto-approved. Where a provider supplies only a description, Chat labels it as a provider description instead of inventing a tool identity. **Recheck status** reloads response and provider readiness without sending a message; **Retry response** is an explicit new attempt. Authenticated Copilot tool execution has not been verified for this change because account access is unavailable; its approval transport is covered by deterministic process and UI checks.

Claude and Codex Chat use a fresh temporary directory each turn. Copilot Chat uses the stable private `copilot-chat` directory inside qa-scribe's Tauri app-data directory, because Copilot saves approvals by directory. After the first Copilot Chat attempt creates it, open an interactive Copilot CLI there and approve the specific tools you want to use. Those approvals remain CLI-owned and apply to later Chat turns. On Linux the default scope is `~/.local/share/io.github.ddv1982.qa-scribe/copilot-chat` (or the equivalent under `$XDG_DATA_HOME`); on macOS it is `~/Library/Application Support/io.github.ddv1982.qa-scribe/copilot-chat`. This directory persists across turns and app restarts; files created there by permitted tools also remain. Ordinary generation and readiness probes continue using fresh temporary directories.

## Ask AI from a Finding or test case

Select a saved Finding or test case and choose **Ask AI** beside Copy and Edit. Manual and generated records use the same chat engine in a separate conversation for that record. Clicking Ask AI while it is open focuses the current Message. Closing and reopening a settled panel starts a fresh conversation; unfinished work remains recoverable from its original conversation.

Sending includes the record's current content, including unsaved edits, without saving it. Notes chat has its own messages, input, images, and tool decisions. Record conversations cannot be added to the Session Note.

A test run has **Ask AI** beside Copy report. Each message includes the current test run report, bounded to 32 KiB. Ask AI can suggest a Result, appended Result notes, or approved application log evidence for one or more cases. **Update** and **Apply all** write the reviewed changes. Going back to the test cases or opening a different run closes the panel. A deleted test run can still be opened from **Recover Ask AI · Deleted test run** to stop an unfinished reply or resolve an outstanding permission prompt.

### Application log access in test runs

| Provider | App-approved Azure log queries |
| --- | --- |
| Claude Code | Linux and macOS, opt-in |
| Codex CLI | Linux and macOS, opt-in |
| Copilot CLI | Use **Add log evidence** on the test case |

Enable **Allow Ask AI to request application logs** in **Settings → Application logs**. Ask about Application Insights logs in a test run conversation. The approval card shows the full KQL, primary target, UTC bounds, and the provider that receives the result. Azure CLI runs with your current account’s permissions. KQL expressions and saved functions can reach additional resources the account can read. Approve each query individually. The app shares up to 100 rows within 32 KiB and a portal link containing the query. The conversation lists recent approved queries, and bounded capture results can be replayed to the same provider while the setting is enabled and the target remains configured. You can apply a suggested capture to a case and undo the attachment. Manual log captures stay local.

The relay adds one tool alongside existing user-configured tools. Claude uses a private MCP configuration and Codex uses a per-server configuration override. [Claude Code MCP](https://code.claude.com/docs/en/mcp) · [Codex configuration](https://learn.chatgpt.com/docs/config-file/config-reference)

Paste or choose screenshots in **Message** using the existing image controls. Attach a screenshot to Message to ask about it, even if it already appears in the record. Updating a record preserves its existing screenshots. They are not automatically sent as chat images or uploaded to Jira.

Describe an improvement and choose **Send**. The reply shows suggested title, content, and finding-field changes. **Update finding** or **Update test case** saves the reviewed change in one action and confirms completion. Ordinary questions and tool requests continue as chat without requiring an edit.

If the saved record changed, request a fresh suggestion. Newer edits made while Update is in progress remain in the editor. Retrying the same proposal after a failed response is safe: an already completed update is read back rather than written again. Legacy Notes suggestions retain their existing Apply, Save, and Undo controls.

Record chat preserves the original local editor snapshot for retry and conflict detection. Larger Findings use a Markdown projection when supported. Test cases retain their exact structure so the model can locate a diagram or image for editing. Repeated identical records refer to their first appearance in the request. The provider context allows 32 KiB per Finding, 64 KiB per Test cases draft and 128 KiB for replay, including references. Local snapshots have a separate 128 KiB limit. An oversized request retains Message and the record edits. Shorten the record or start a fresh conversation as the error directs.

## Prepare a Jira story for testing

In **Settings → Generate may read**, enable **Jira issues**. Choose Codex and sign in to Atlassian for Codex, or choose Claude Code with its Atlassian connector. In **Jira story requirements**, choose the default depth, allowed sources, output language and extraction instructions. Save Settings.

Start in the Note’s **Ask AI** panel with `I want to test SHOP-412. Focus on expired links.` Choose **Import Jira story** or **Send as chat**. You can also paste a key or Jira Cloud browse link into an empty Note, enter `/jira SHOP-412` on its own line and press Enter, or choose **Import Jira story** in the command palette or Session sheet. If more than one Jira site is connected, use the full link, such as `https://example.atlassian.net/browse/SHOP-412`. One Session tracks one story.

**Choose how much to read**

| Depth | Sources |
| --- | --- |
| Quick | Story description, acceptance fields and metadata |
| Standard (default) | Story plus up to 20 comments, 3 subtasks and 2 linked Confluence pages |
| Thorough | Story plus up to 100 comments, 8 related issues including subtasks, parent and linked issues, and 5 linked pages |

Only enabled sources are requested. Comments and subtasks start enabled. Confluence requires both read access and the referenced pages option. QA Scribe checks the description for direct same-site page links with numeric IDs. It skips Confluence when there are no supported links. It does not search for other pages. You can explicitly supply up to four local text copies of named attachments (TXT, CSV, JSON or Markdown, 16 KB each) at any depth. Only filenames are matched. The app does not download attachment binaries.

Check the reference and focus before choosing **Extract requirements**. The first read verifies the site and issue. Optional sources are requested together only when needed. **Skip optional sources** continues with the primary response including any embedded comments. **Cancel import** leaves the Session unchanged. Provider calls use read-only tools for lookups and no tools for extraction. Retrieval uses low reasoning when the selected model advertises support. Extraction keeps your model preference.

If the provider returns invalid review JSON or unverifiable quotations, QA Scribe retries extraction once against the same evidence, without rereading Jira. The extra provider call appears in Import details. The second response must pass the same checks.

**Review and apply**

Check each requirement’s quote and source. Edit wording or deselect requirements. Questions, exclusions and suggested checks stay separate from approved criteria. A matching quote verifies wording but cannot prove the interpretation. **Apply to Note** saves the Session sheet, criteria and reviewed story together. **Apply & prepare tests** also opens the test setup. Generating remains an explicit action. Copilot can generate from approved material.

The managed section above **My testing notes** is rendered from the saved review. It includes the goal, an expandable description excerpt, approved criteria and context. Open a citation for its quotation and source links. **Source coverage** lists each included field, comment, related issue and page. A citation means a displayed point uses that source. An included source may have no citation. Duplicate sources share the same quotation. **Import details** shows time and provider-reported token counts per call when available. Repeated passages are sent once while retaining the source names. The clipboard includes the story and your observations. The free-text editor and screenshots stay separate so refreshes preserve them and generation receives the approved criteria once.

**Review incomplete sources**

The importer splits 64,000 bytes of normalized evidence across the selected sources. Short fields release unused space. The main story and acceptance fields have priority, followed by linked pages, related fields and comments. For long documents it favors passages matching the title or testing focus, explicit rules and table rows. Confluence Markdown, storage HTML and structured Atlassian documents are converted to readable text. **Excerpt only** means some text was omitted. Check the original before treating coverage as complete.

For an empty, unsupported, denied or missing response, expand **Source coverage** and choose **Retry** beside a missing page, related issue or discussion. For an applied review, open **Update from Jira → Saved review → Source coverage**. Check your account and permissions first if access was denied. To include a source skipped at a depth limit, change the import options and refresh.

Retry rechecks the site and story links. Only the chosen source is requested in the follow-up and sent for separate extraction with your saved focus. It does not resend local files or the other evidence. Review the additional points before applying. If the story changed, refresh it instead. Import details retain the original read counts and list retries separately.

**Update from Jira** rechecks access and data. When the evidence, focus, extraction instructions and model settings still match, QA Scribe can reuse the interpretation. Notes Ask AI includes reviewed criteria and background in the space remaining after editable Note text. Only the editable text can be rewritten. Unchanged criteria keep their IDs. Editing an imported criterion on the Session sheet assigns a fresh ID so existing tests are flagged for review. Replacements get new IDs and older drafts are flagged for review. Changed or missing criteria default to keeping local work. Check warnings before removing anything. An incomplete read can omit a requirement. A generated Session title follows the Jira summary until you customize it.

The provider can receive issue text, relevant comments, the testing focus, selected attachment text and previous requirements for matching. The local review stores extracted points, source names, quotes, a description excerpt of up to 6,000 characters, timestamps, read statistics and review decisions. The evidence budget is 64 KB and the Session sheet allows 8,000 characters for all criteria. An unverifiable primary issue stops the import without saving.

## Draft Jira work in chat

Ask the coding agent to draft Jira content from the selected record. Review the content, then answer its missing-detail questions. Follow-ups can cover a new issue or subtask, project or parent, configured issue type, and required fields. For Findings, request the exact configured type **Finding subtask**. For Test cases, choose the type you want.

When the agent offers reply choices, click one with an empty composer or type your own answer. A choice sends its visible text. Pending text and images remain intact when a direct choice cannot send. Old choices become inactive once the conversation moves on or their original record is no longer selected.

Preparing an action request fills an editable Message. Review it and choose Send to ask your configured agent to act. Its Jira access and tool permissions remain CLI-owned. Chat shows the agent's reported result and links. Copy on the record remains a clipboard action.
