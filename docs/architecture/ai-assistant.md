# AI assistant design (current, updated 2026-11-20)

This page maintains the current contract for the AI assistant. Decisions 0094/0095/0096 define its three uses and confirmation before writes. Later extensions include web search (0109), local conversations (0110), the sidebar and floating window (0116), image/PDF attachments (0117), and **expanded permissions in 0118** (see [Expanded permissions](#expanded-permissions-0118) at the end). Since 0119, ChatGPT accounts also use formal tool calls (see the end). If limits or rules in Sections 4 and 5 conflict with 0118, the rules at the end take precedence. A1–A3 and later features have recorded software acceptance and independent review. Compatibility with live services and live tool round trips still have unverified cases. See the [roadmap](../roadmap.md#real-service-checks).

- See the [roadmap](../roadmap.md#work-in-order) for the remaining work and what every work package has to meet.
- AI connections (sign-in, API keys, models, and reasoning effort) are integrated. See [0091](../decisions/README.md#0091-ai-connections-part-1-openai-only-with-chatgpt-sign-in-authorization-and-api-keys) and [0093](../decisions/README.md#0093-ai-connections-part-2-chatgpt-account-and-three-api-entries). See [Session rules](#chatgpt-session-lifecycle) for the follow-up design on ChatGPT sign-in.
- This page takes precedence if it conflicts with earlier design drafts (0035, 0055, 0066, and the three "design drafts for review" in `product/features.md`). Topics in those drafts that this page does not cover are future directions beyond the first version's requirements. See [Relationship to earlier design drafts](#relationship-to-earlier-design-drafts) at the end.

<a id="chatgpt-session-lifecycle"></a>

## ChatGPT sign-in and session rules

Design direction confirmed on 2026-11-19, based on [0121](../decisions/README.md#0121-align-chatgpt-sign-in-and-session-rules). The rules below define the sign-in, refresh, and sign-out behavior that users observe.

The Electron main process stores accounts and sessions through `safeStorage`. The UI reads status and local account numbers over IPC. Users initiate account additions, removals, switches, and authorization. Sessions refresh only when an actual request needs a refresh.

1. **Sign-in and switching.** Use the system browser, a short-lived callback listener bound to `127.0.0.1`, independent state and nonce values, and S256 PKCE. Keep `/auth/callback`, use the exact same callback address for authorization and code exchange, and check the Host and path on callback. Repeated clicks reuse the current attempt, and each attempt processes only one valid callback. Reject duplicate security parameters and ignore unknown parameters within length limits. The callback page only confirms receipt, disallows caching and referrer transmission, and loads no external resources. The application shows signed-in status only after validation and commit. Cancellation and timeout cover callback waiting, exchange, and validation. If the commit has completed, return the committed status. A failed or canceled switch leaves the previous session intact.
2. **Identity and plan access.** Validate the signature, issuer, audience, time, nonce, and account identity. For the audience, accept only the single client ID issued for this project, represented as a string or single-element array. For an unknown signing key, refresh the public-key list once from the fixed source. End the current authorization when `access_denied` is received. If exchange and identity verification succeeded and plan access was not granted, show that the account is signed in and the plan is disabled. The scope returned by OpenAI determines plan access. A refresh token is optional when offline access was not granted.
3. **Local consistency.** Commit the account identity, issued client ID, tokens, expiration, and session status atomically in one protected record. Operations that change the active session invalidate earlier attempts and refresh results. Fix the existing single active session and sign-in entry point first and reuse the local AI credential store. If older records store settings and tokens separately and their link to the same account cannot be established, retain the original records and prompt the user to reauthorize using the original client. Keep the original files until the new session passes verification. Once the new format is active, use only the new session write path.

**Accounts and workspaces.** AI services settings retain up to 16 registrations. Each registration stores its issued client ID, verified identity, stable number, session, enabled status, and model preferences. Two workspaces with the same email address are stored separately. Reauthorization reuses the original client. Adding an account uses dynamic registration. A failed code exchange retains the issued client ID for retry and does not store the authorization code. The local host UUID persists across restarts, sign-outs, and new sign-ins. Sign-out and removal affect only the account that initiated the operation. At 16 registrations, keep the add button disabled, display 16/16, and prompt the user to remove a signed-out or pending registration.

Previously atomically saved single-account records and that account's model preferences can be read directly. Move them into the registration list together on the next authorized write. Cancellation, switching, and invalidation checks block requests from previous sessions. After a switch, an explicit rejection or verified rotation updates only the original registration matching the refresh token and authorization nonce and preserves the state of other workspaces.

**Account settings UI.** The ChatGPT card shows the account, a sign-in or sign-out button, and an independent On/Off switch on each row, with an option to add an account. Records with the same email or no email show a local number. Sign-out and removal require confirmation. Off retains the local session and model preferences. The first successful sign-in enables and selects the first account. Adding or enabling other accounts thereafter adds choices. An upgrade preserves the previously active account, and other signed-in accounts remain available in the assistant.

**Assistant selection.** The composer's "Account" menu shows signed-in accounts that are On. Select an account for ChatGPT requests. When plan access is temporarily unavailable, the menu still lists the account, retains the selected identity, and pauses sending. It prompts the user to sign in again or authorize plan access, and the Settings entry leads to recovery. "Switch account" in Settings opens the same assistant menu. Turning off or signing out of the current account clears the selection so the user can explicitly select again. Switching immediately invalidates the previous account's sending permissions and catalog results and restores model and reasoning preferences for the new account.

**History management.** "View conversations" in Settings opens the assistant's history list, and "Manage history" expands retention and clearing controls. Before clearing history or shortening retention, show the number of affected conversations and whether the current one is included. When the current one is included, the assistant leaves it as the user confirms, before the deletion is sent, and keeps the unsaved draft ([decision 16.2](one-folder-app.md#decisions)).

**Explicitly enable plan access.** When the user chooses to enable plan access, request the full permissions using the existing client ID and add `prompt=consent`. Switch to `force_reconsent` only after OpenAI confirms support for this integration. Ordinary sign-in and refresh do not force renewed consent. If plan access is unavailable, preserve any available account state and let the user decide whether to switch to API key billing.

**Authentication request destinations.** The main process verifies the discovery document from the fixed HTTPS issuer. Token, public-key, and revocation requests reject redirects. Revocation uses the verified address in the discovery document. Only the main process may send the sign-in hint to the fixed OpenAI authorization endpoint. The hint stays out of the renderer, and URLs containing it stay out of logs. Even when a hint is used, validate the new tokens and check the selected registration as usual.

| What happens during refresh or sign-out                                          | Application behavior                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The access token is still valid, and it is too early to refresh                  | Continue to use the access token before expiration and honor the server's `earliest_refresh_at`                                                                                                                                                                                                                                               |
| Refresh is available                                                             | Allow one refresh at a time per account. Record the attempt before sending. Rotation completes only upon receipt of a valid replacement refresh token. Atomically replace tokens, permissions, and expiration, and update plan access based on the permissions actually granted                                                               |
| The request is confirmed unsent, or there is an explicit result with no rotation | Retain the current token. Continue using it while valid, and retry later with bounded backoff                                                                                                                                                                                                                                                 |
| The request may have been sent and the outcome is unknown                        | The process that initiated refresh may use the old access token while it remains valid and has not been explicitly rejected. If the unfinished marker remains after restart, stop using that session and prompt for reauthorization. This prevents continued use of a token that was explicitly rejected when the result could not be written |
| Explicit invalidation, revocation, or configuration error                        | Stop using the tokens upon invalidation or revocation and allow reauthorization with the issued client. Record `invalid_client` separately as an invalid registration. Settings prompts the user to add the account again or check the configuration and blocks reuse of that client                                                          |
| The user signs out                                                               | Immediately block new requests and writes from earlier results. Commit sign-out locally first, then report whether remote revocation was confirmed. If the local write fails, continue to block the current process from using the session and prompt the user to retry sign-out                                                              |

A network timeout or generic 5xx cannot establish that the refresh token did not rotate. Error handling uses recognized OAuth error codes only. The UI and logs do not show raw responses, authorization URLs, or tokens. Status queries have no write side effects. Settings and the assistant read the same account and availability results, and the assistant checks the active session again before sending a request.

A refresh can omit a new ID Token, in which case the verified identity is retained. If a new ID Token is returned, verify its signature, time, and binding to the original issuer, client, and user identity. A nonce, if returned, must match the original authorization, and `auth_time` still denotes the original sign-in time for this session. If the replacement refresh token is missing or validation of a successful response fails, treat the outcome as unknown. The old refresh token does not establish successful refresh.

After sign-out, credentials needed for revocation remain in memory only for the bounded current operation. An empty HTTP 200 means that the submitted token was revoked or was already invalid. If an earlier rotation outcome was unknown, this response cannot establish that the unknown new token was revoked. Keep the "Revocation unconfirmed" status and provide the ChatGPT management entry point. Transport failures allow bounded backoff within that operation. Start a new session for the same registration only after the old revocation operation finishes. Do not resend an old revocation after reauthorization or restart.

Sign-in only applies changes related to the account involved. Users can change the model or reasoning effort while browser authorization is pending. Sign-in completion preserves settings saved in the meantime. If the user explicitly selected the API connection while waiting, a late sign-in result does not switch back to ChatGPT. For the first sign-in, the default selection is based on the settings still effective at commit.

When registrations switch or permissions change, discard the previous account's model list and late results. Before sending through ChatGPT, validate the model and reasoning effort against the current account's catalog. If an explicitly selected model is missing, the user must select it again. If no model preference was saved, use the first catalog entry. If no reasoning effort was saved, use the default level explicitly provided by the model catalog when it remains supported. If the catalog has no valid default, omit the effort parameter. The assistant shows the selected account in the "Account" menu. Quota errors provide a ChatGPT plan management entry point. Terminal authorization errors trigger a status refresh. Generic 401/403 or workspace policy denials do not establish revocation, trigger sign-in loops, or automatically switch billing.

**Offline acceptance.** The first batch uses fake services and temporary credentials to test duplicate callbacks, cancellation after callback, failed account switching, changing the service entry point during sign-in, mismatched old records, concurrent refresh, loss of connectivity after sending followed by restart, local sign-out write failure, and races between sign-out and refresh. It then covers different registrations for the same email, explicit renewed consent, refresh responses with no ID Token or the wrong identity, a missing replacement refresh token, late model lists, revocation returning 200 with the rotation outcome still unknown, and rejected redirects for authentication requests. The status page, assistant sends, and model list should reach consistent availability conclusions for the same state. Verify live sign-in and the system credential store separately.

[OpenAI sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) · [Accounts and refresh](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) · [Error handling](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery) · [Model catalog](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) · [Usage UI](https://developers.openai.com/siwc/ui-ux-guidelines) · [OIDC refresh](https://openid.net/specs/openid-connect-core-1_0.html#RefreshTokenResponse) · [OAuth revocation](https://www.rfc-editor.org/rfc/rfc7009.html#section-2.2)

## 1. Requirements confirmed by the user

| Question                           | User's decision (2026-11-14)                                                                                                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| What does the first version do?    | Explain words and sentences, generate example sentences, and analyze sentences. Results can be saved as example sentences or saved to notes after confirming what to save                                                                        |
| Should conversations be saved?     | The first version does not save them. Since 0110 they are stored locally only, with selectable retention (see the end)                                                                                                                           |
| Can the assistant read and write?  | It can read and write. Writes require user consent                                                                                                                                                                                               |
| Notices and permissions for writes | Adopt the "save confirmation card" in Section 5 of this page (the user asked to put the proposal in the plan, thereby adopting it)                                                                                                               |
| Saving other AI-generated content  | **All AI writes require prior user consent**, including future "Generate Chinese explanation" functionality. The earlier statement in 0029 about "saving automatically on success" did not reflect the user's decision and was corrected in 0096 |

## 2. What the user sees

> **0116 (2026-11-16) update**: The assistant now has two modes, "right sidebar / floating window." The entry point, title row, and composer follow "UI layout (0116)" below. This supersedes the earlier descriptions in this section of a fixed-position floating window and a title-row model dropdown.

### UI layout (0116)

- **Entry point**: The "AI" button in the top right (the sole entry point since 0116. The circular button in the bottom right was removed at the user's request, and this button shows the number of cards awaiting confirmation). The close button collapses the assistant and returns focus to the top-right button. Esc collapses the assistant only when focus is inside it or nowhere. An Esc keystroke already handled by a menu or an input on the page does not close the assistant.
- **The right sidebar opens and closes manually**: It stays open when the user views words or notes or goes to Settings from the assistant. The floating window and slide-out panel collapse first.
- **Focus**: Focus moves to the input box when the user opens the assistant or switches modes. Repositioning that is due only to the window widening or narrowing does not steal focus.
- **Two modes** (`features/assistant/layout.ts`, `AssistantWindow.tsx`):
  - Right sidebar: hosted by the resizable panel in `app/AppShell.tsx` (`AssistantSide`), with a default width of 400 pixels. Its widest is `dockMax` in `layout.ts` (spec D9, 0133): the smallest of 900 pixels, half the window, and the window less the page's 360 pixels and the 1-pixel handle. `AppShell` also keeps the page's 360 pixels within the area beside the left sidebar (measured), so the panel and page limits always fit together; with the left sidebar expanded at about 900 pixels the panel is about 280 pixels wide. Its narrowest is 320 pixels when that room exists, otherwise the room left.
  - Floating window: `FloatingWindow`, movable by dragging the title row and resizable by dragging edges and corners, with a minimum size of 340 × 420. It stays within the application's window.
  - The button in the title row switches modes at any time. The application remembers the previous mode, sidebar width, and floating window position and size in one local record written only on dragging or switching. The right sidebar is the initial default.
  - Docking is allowed whenever the window is at least 900 pixels wide (0133 removed the 900–1099 pixel range in which the floating window was forced). Below 900 pixels, use a slide-out panel. The floating window's surface uses the page background token (`bg-background`) in both themes.
- **Title row**: Title, history, New chat, switch mode, and close (icon buttons).
- **Composer**: The rounded container holds attached material, the input box, and a bottom row in that order (the "+" menu, a web search label, the "Model and reasoning" menu, and Send/Stop). "+" offers Upload files and the Web search switch. Users can drag in images or PDFs and paste screenshots. The label and upload menu show no hover descriptions (at the user's later request).
- **Model and reasoning**. The assistant composer shows and switches models and reasoning effort for ChatGPT accounts and API providers. The model menu lists available models directly and preserves the catalog order for ChatGPT accounts, Claude, and Gemini. The OpenAI API key catalog is sorted from newest to oldest by creation time. The first entry is the application's initial model. Reasoning effort is ordered from lightest to heaviest and only marked "(Default)" when the catalog provides a valid default level. Explicit user selections for model and effort take precedence. `window.ai.setModel` saves them separately. The API key connection uses the service default if effort was not explicitly selected.

<a id="api-key-availability"></a>

### API keys and assistant provider selection (0122)

The API key section of Settings → AI services keeps a row and one locally encrypted key for each of OpenAI, Claude, and Gemini. Each row directly shows a password input, Save, Check, and an On/Off switch. The password field masks new input. After a successful save, the field is cleared and shows the fixed `****`. Enter and save a new key to replace the old one. The remove icon to the right of the input lists the provider name. On confirmation, it clears the locally saved key for that row. In narrower columns the action buttons wrap to the next line.

Green On adds the provider to the assistant dropdown. Multiple providers can be enabled at once. In API mode, the assistant composer selects one enabled provider. The switch button on the Settings page opens the same dropdown.

Turning off or removing the current provider clears the selection, which the user can then make again. Off retains the key, model, and reasoning effort. Once re-enabled, the provider is available in the dropdown, and the user chooses whether to switch. Older settings retain the selection and preferences. Existing keys default to On, and the first key save preserves the previous default selection behavior. Before each API generation is sent, the main process checks the provider and key. Switching or turning off a provider interrupts only affected API conversations. Check reads the model catalog using the key saved for that row. It distinguishes successful verification, no compatible models, and connection failure. Gemini supports the authorization key format and still-valid older standard keys. Each provider's requests are limited to its own HTTPS addresses and reject redirects. The old paid connection tests remain in a test environment with injected fake services.

Account or provider actions cancel only the affected connection. Each question can have a local recipient label. ChatGPT uses the registration ID, and APIs use the provider name. The label is retained with the local conversation. If history lacks a label or the selected recipient changes, the next send shows the new recipient. The user can cancel, proceed with existing history and available attachments, or start a new conversation that sends only the current question and its attachments. Confirmation checks the recipient again, and the main process uses this expected destination to constrain the actual request.

### Settings cards and connection methods (0124)

The connection dropdown and card titles use the same names. The mode saved by the main process determines whether each card can be used and the selection dot alongside its title. A green dot shows the active selection even before sign-in or saving a key. The other card keeps the account, saved masking, and switches for each row readable, with action controls disabled. Unsaved key drafts stay on the current page and are restored when the user switches back. Automatic execution and conversation history are managed in their respective sections.

The user can switch connections only once the connection operation in Settings has finished. Browser sign-in can be canceled in the account card while pending. Switching while the assistant is answering requires confirmation before the answer is stopped and the new mode is saved. After success, Settings and the assistant both read the current connection again. Saved sessions, keys, per-row switches, and the assistant's confirmations for sending history follow their respective rules.

Reopening the assistant on the same connection reads the model catalog once. During refresh it retains the models and reasoning effort descriptions from the last successful response in memory. The first read shows loading and then the model menu. Catalogs are distinguished by ChatGPT registration ID or API provider. Connection operations in Settings and account or provider switches in the assistant clear the catalog and invalidate late results. On mount, Settings reads only its own state and notifies the assistant to refresh once a connection operation completes.

### Entry points

- **Global entry point**: The AI button in the top right opens and collapses the assistant. The circular entry point in the bottom right was removed. See the preceding section for mode, position, and narrow-window rules. Navigating between pages preserves the current conversation. When the assistant is collapsed, the top-bar button shows the number of cards awaiting confirmation.
- **Shortcut buttons**: Clicking one opens the conversation window and sends a prepared request directly, so the user can send without typing.

  | Location                                                                 | Button                    | Included context                                                                           |
  | ------------------------------------------------------------------------ | ------------------------- | ------------------------------------------------------------------------------------------ |
  | Toolbar after selecting text in a PDF (next to the existing "Save word") | Explain, Analyze sentence | Selected text, material name, page number, and location                                    |
  | Entry on the dictionary page                                             | Explain, Make examples    | Headword, reading, and dictionary definitions (text from JMdict or an imported dictionary) |
  | Word detail in "Japanese → Vocabulary"                                   | Explain, Make examples    | Saved word's headword, reading, and definitions                                            |

- Buttons are available only when AI is connected. With no connection, clicking displays "Connect in Settings → AI services first." and a button to go there.
- If a shortcut button is clicked before the previous answer finishes, the content is added to the conversation as a context card without automatic sending, and the prompt "Send after this answer finishes." is shown.
- A shortcut request appears as a user message in the conversation, such as "Explain: 毎朝パンを食べます", so the user can see what was sent.
- **Sidebar responsibility**: The right sidebar hosts the assistant only. The old dictionary and notes tabs were removed. Lookups are available in the small reader window and on the dictionary page. See the preceding section for Esc behavior. It must respect keystrokes already handled by other inputs and menus.

### Conversation window

From top to bottom:

1. **Title row**: Title, history, New chat, switch mode, and the collapse button on the far right. The model and reasoning menu is in the composer at the bottom.
2. **Included context**: The items included for this turn appear as small cards, for example "Selected text · 第3课.pdf, page 12." Click × to remove any card. When the user types a question, the context accompanies the next message.
3. **Message list**: User messages appear on the right. Assistant replies appear on the left and stream in character by character. Replies render Markdown headings, lists, bold text, tables, and code. HTTP(S) links open in the system browser. Raw HTML and external images remain inert.
   - The body is followed by the current turn's example sentences or application operation cards, collapsed sources, and actions to copy, regenerate, and save. The model and character count are in the details.
   - The "Stop" button appears while the answer is in progress. Stopping retains what has already arrived and labels it "Stopped."
4. **Input box**: Multiline input. Enter sends, and Shift+Enter inserts a line break. While a message is in progress, the user can type in the box and must wait before sending again. The "+" menu offers upload and web options. After an upload, a paperclip button lets the user view or remove pending files. The web search switch and checkmark are both in the "+" menu, and supported connections start with the switch on. The ChatGPT account entry shows an avatar and a dropdown arrow, with the current account on hover. The model entry shows the logo of the current provider (ChatGPT, Claude, or Gemini) and a dropdown arrow. Hover or expand to see the model and reasoning effort.

### First-use notice

Show a disclosure notice before the first send. Included text, questions, uploaded files, and saved words or notes the assistant is permitted to query will be sent to the current provider. Conversations stay on this computer and do not sync, and writes to learning content still require individual confirmation. The application remembers the user's confirmation locally. Decision 0117 raises the notice to v4, so existing users confirm again. The trilingual resources define the exact wording.

## Reply layout design

This section covers the implemented reply reading order, collapsible sources, citations, and their corresponding acceptance scenarios. The sidebar, narrow window, and floating window use the same presentation. The design draws on the Radix versions of shadcn/ui Message, Inline Citation, Sources, and Attachment. Body typography uses the Typeset font sizes, line heights, and paragraph spacing. [Message](https://ui.shadcn.com/docs/ai-elements/radix/message) · [Typeset](https://ui.shadcn.com/docs/typeset) · [Attachment](https://ui.shadcn.com/docs/components/radix/attachment)

### Reply fonts

The reply area uses the application's shadcn/ui theme font variables. Body text, headings, links, attachments, and collapsed sources use the same font order: Segoe UI, Microsoft YaHei UI / Microsoft YaHei, followed by Chinese and system fallbacks for each platform. Japanese example sentences and selections marked `lang="ja"` prefer Japanese fonts such as Yu Gothic UI for complete glyph coverage. Code uses monospace fonts such as Consolas. Body text is 14 px, with 1.7 times line height and 12 px paragraph spacing. The official Typeset supports configuring the same type of typography with font variables for body, headings, and monospace, as well as font-size, line-spacing, and block-spacing variables. [shadcn/ui Typeset](https://ui.shadcn.com/docs/typeset)

### Reading order

1. User messages appear in bubbles on the right. Sent PDFs, images, and selected text immediately follow their messages and show each material's name, type, and any known page number or size. Unavailable historical attachments retain the filename and status. Opening is available only for registered files or page numbers the main process can resolve.
2. The AI reply body is left-aligned and uses the conversation background. First standardize paragraphs, headings, lists, quotations, and code. Suggested starting values are 14 px body text, 1.7 times line height, 12 px paragraph spacing, and a maximum width of 680 px. Narrow windows use the available width. Wide tables and code scroll in their own areas. Mixed Chinese, Japanese, and English text wraps naturally. The UI continues to use the applicable language.
3. Example sentence cards, submitted note operations, write proposals awaiting confirmation, and actually generated files occupy separate areas after the body. Examples retain kana, translations, and save actions. Note and saved-word operations use real receipts to show whether they're awaiting confirmation, submitted for processing, or completed. A file mentioned by the model gets an actionable card only after the application actually generates or registers it.
4. If there are sources, the answer initially shows only a single "Sources · {count}" row. Expanding it shows deduplicated web page titles and domains, workspace materials actually consulted, and search counts. Web citations and local materials have clear type names. Multiple citations of the same page yield one list item. Copy, Regenerate, and Save to note are on the last row and can wrap in narrow windows. The model and character count are in the details.
5. During generation, keep the body already output and show the waiting status only at the current turn. Preserve scroll position while the user reads earlier content. After stopping or encountering an error, show the status near the affected answer and keep the generated content readable. Confirmation, error recovery, and retry use the application's existing entry points.

### Generated files and operation receipts

Completed answers can include TXT, Markdown, CSV, TSV, JSON, or YAML files. Each file is limited to 96 KiB. The answer retains the filename and UTF-8 content. Clicking "Save file" opens the system save dialog, and canceling produces no write. Reopening a conversation restores file cards from the retained answer. Example sentences and explanations can be shown and copied in the same answer. JSON successfully parsed into example sentence cards is removed from the body.

Application operations retain receipts with the original proposal, recording states such as awaiting confirmation, completed, partially completed, failed, discarded, and undone. The next turn reads itemized receipts, and a reopened conversation can show the result. Submitted operations can be recorded while the answer is still being generated. If a confirmable outcome is lost during execution, retain "Result unverified".

### Inline citations, links, and earlier conversations

OpenAI web search requires clickable inline citations. Provider-supplied positions accompany the body text to the UI and retain the URL, title, and corresponding text range. Associate them with output segments, deduplicate citations repeated in the final aggregate and stream events, check offsets for Chinese, Japanese, and emoji, and retain the events collected in the stream if the final aggregate is empty. Use the existing system browser entry point for explicitly clicked HTTP(S) links. Raw HTML remains inert, and external embedded images do not need to load in the background. [OpenAI web citations](https://developers.openai.com/api/docs/guides/tools-web-search) · [ChatKit annotation example](https://openai.github.io/chatkit-python/guides/add-annotations/) · [Sources](https://ui.shadcn.com/docs/ai-elements/radix/sources)

Current stream parsing retains only web URLs and titles. In the staged implementation, first make the existing sources list collapsible and improve body typography, then add optional citation positions to stream parsing, completion events, and local conversation storage. Display inline citations only for valid positions. Earlier conversations and actual sources with unknown positions remain available in the collapsible section. Regular Markdown links keep link semantics, and URLs included directly in an answer are ordinary links. Notes and PDFs navigate to the original record only when a verified local reference exists. Saving as a note continues to use the note use case and confirmation card.

### Implemented scope

Valid positions from OpenAI and ChatGPT account connections can be shown as clickable numbers. Valid positions are saved with history. A manual stop preserves citations already received that can be positioned. Claude citations and citations without usable positions stay in the sources list. Earlier conversations retain their existing body and sources. Notes and saved words with host navigation entry points can be opened from Workspace sources. Sent PDFs and images continue to show their names, types, and sizes.

### Acceptance

Use long-answer, ordinary-link, duplicate-source, long-filename, wide-table, and interruption examples. Test at 320 px content width, common sidebar widths, and with a wide floating window. Cover light and dark modes, keyboard opening of citations and source details, and reading earlier content without interruption while the stream appends. Also check Chinese, English, and Japanese UI, restoration of PDFs or images, example sentence cards, and save confirmation. Use existing focused desktop scenarios and the parsing tests needed to verify the scope of impact. [WCAG2ICT reflow guidance](https://www.w3.org/TR/wcag2ict/#applying-sc-1410-reflow-to-non-web-documents-and-software)

## 3. Three uses

Each use consists of "a prepared request + included context." The user can then ask follow-up questions or request revisions in the same conversation. Explanations and analyses are in Chinese. Example sentences are in Japanese and include readings and Chinese translations.

- To control costs, when included selected text exceeds 2,000 characters, send only the first 2,000 and state this on the context card.
- Each request has an answer limit of about 4,096 tokens. Reasoning effort uses the value selected in Settings for the current model.
- While generating example sentences, show "Generating examples…" until the full structured result arrives, then display the whole group at once.

| Use              | Key points in the outgoing request                                                                                                                                                                                                            | Answer format                                                                                                                                                                                                                                                            |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Explain          | Explain meaning, reading, and usage in the current context, and point out potential misunderstandings. If dictionary definitions exist, base the explanation on them and distinguish the "original dictionary text" from the "AI explanation" | Markdown with fixed subheadings `意思` (Meaning), `读音` (Reading), `用法` (Usage), and `注意` (Notes), omitting subheadings with no content                                                                                                                             |
| Analyze sentence | Break it into words (word form, reading, part of speech, and meaning), list grammar points, and translate the full sentence                                                                                                                   | Markdown with fixed subheadings `拆词` (Word breakdown, a table with Word / Reading / Part of speech / Meaning), `语法点` (Grammar points, a list), and `翻译` (Translation)                                                                                             |
| Make examples    | Generate 3 example sentences around the word or sentence (follow-ups can change the number, difficulty, or setting)                                                                                                                           | **Structured result** with one item per sentence, including `ja` (Japanese), `reading` (kana for the full sentence), and `zh` (Chinese). A line of explanation is optional. The UI shows a numbered list with a read-aloud button beside each sentence (reusing `speak`) |

- **Fixed subheadings** let the user select sections individually when choosing "Save to note." If the model does not follow the format, display the answer as usual and allow selection by paragraph.
- **Example sentences are structured** so users can select, edit, and save them individually. See [Section 8](#8-technical-structure-for-implementers) for the implementation.
- For follow-ups such as "Make it easier," "Use a workplace setting," or "Keep sentence 2 and rewrite the rest," the model produces a new group of example sentences in the same conversation. Each group has a number (group 1, group 2, and so on), and each sentence has a stable number (for example, `2-3` means sentence 3 of group 2). Interpret "Keep sentence 2" by its number, independently of display order.

## 4. Reads (no individual consent required)

| Stage               | What the assistant can read                                                                                                                                             | How it reads                                                                                                                                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| First part          | Context included in this turn and the dictionary definitions for included entries                                                                                       | The application assembles and sends the data with the request                                                                                                                                                                 |
| From the third part | Additional queries cover the word list (headwords, readings, definitions, and example sentences) and notes (title and plain-text body, up to 8,000 characters per note) | The model requests a query using a "read tool." The application executes it and sends the result to the model. The answer lists the items consulted underneath, for example, "Consulted: word list — 食べる, note — Lesson 3" |

- **Read tools exclude** keys and sign-in credentials, settings, entire materials that were not included, review records, and recordings. (From 0118, they can read the review summary, the most frequently forgotten words, and the current page of an open PDF. Keys, credentials, settings, recordings, and whole PDFs remain out of scope.) A PDF selection sends only the selected text. If the user uploads an image or PDF, the original file is sent under 0117. Upload support does not give the assistant permission to scan local materials on its own.
- The first-use notice explains that the current AI provider receives the content read.
- Read tools are limited to 4 calls per turn to avoid redundant round trips that incur costs. (Since 0118 this is 12 calls, note reads allow up to 20,000 characters per note, and 6 read tools were added. See [Expanded permissions](#expanded-permissions-0118).)

## 5. Writes: Save confirmation cards

### Rules

1. **The assistant leaves data changes to confirmed actions**. Every write first becomes a save confirmation card in the conversation. The write runs when the user clicks "Save selected."
2. **Every save requires a click**. The first version has no "Automatically save in future" (以后自动保存) option.
3. **Additions only** (expanded from 0118: the assistant can propose editing a note, removing words from the word list, moving notes to the trash, and deleting example sentences. Permanent deletion is still excluded. With the setting enabled, reversible actions proceed without waiting for confirmation. See [Expanded permissions](#expanded-permissions-0118)). The assistant can only add example sentences, create notes, and append to existing notes. Existing example sentences and note content cannot be changed, and the assistant cannot delete anything. Only the user can delete items on the Vocabulary or Notes page.
4. **Writes use ordinary business entry points**. Card saves call the same use cases as manual actions on the page (0055). There is no separate write path for AI.

### How cards appear

- The user clicks "Save examples" or "Save to note" below the answer (second and third parts).
- In the conversation, the user says "Save sentences 2 and 3" or "Save this analysis in the Lesson 3 note." The model calls the "propose save" tool, and the application generates a card (third part). The model can only **propose** the action and cannot execute it.

### Card contents

```
┌ 保存到生词「食べる」的例句 ───────────── [换一个生词 ▾] ┐
│ ☑ 毎朝パンを食べます。                                  │
│     读音 ☑ まいあさパンをたべます                        │
│     中文 ☑ 我每天早上吃面包。                            │
│ ☐ 昨日は何も食べなかった。                              │
│ ☑ 一緒にご飯を食べませんか。         （文字可以直接改） │
│ ☑ 同时把「食べる」加入生词本         （已在生词本时不显示）│
│                                                         │
│ 将给「食べる」新增 2 条例句                              │
│                              [不保存]   [保存所选]      │
└─────────────────────────────────────────────────────────┘
```

- **The destination** can change, including the saved word the example sentences are attached to. The included word is the default. If a sentence was included, the user must choose a word first. The selector searches the word list and the base dictionary (JMdict). Selecting a word outside the word list generates the same entry ID as specified in 0086 and shows the "Also add “{word}” to saved words" option. For notes, choose between creating one (provide a title, generated from the included content by default, for example, "Analysis: 毎朝パンを食べます") and appending to an existing note selected from the notes list.
- **Select items individually**. All are selected by default. A Japanese example sentence with an exact match under the saved word starts unchecked and is marked "Already exists." Readings and Chinese translations can be deselected separately for each sentence. Select note content by subheading or paragraph.
- **Text can be edited directly**. Edited items are marked "Edited by you" when saved.
- **The summary at the bottom** explains what will happen, for example, "Create “Analysis: 毎朝…” with 3 sections."
- "Save selected" is disabled when no items are selected.

### Card states

| State                    | Display                                                                              | Available actions                                                       |
| ------------------------ | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Awaiting confirmation    | As shown above                                                                       | Select items, edit text, change the destination, save, or discard       |
| Saving                   | The button shows a spinner                                                           | Wait                                                                    |
| Saved                    | Collapses to one line, "Saved 2 example sentences to ‘食べる’ · View"                | Click "View" to open the corresponding saved word or note               |
| Destination changed      | "This note has changed. Review it again before saving."                              | Read the destination again before clicking save. Nothing is overwritten |
| Destination being edited | "“Lesson 3” is open in the editor. Leave that note before appending."                | The user can save after leaving that note                               |
| Failed                   | Explain the reason, such as database unavailability, and retain selections and edits | Retry                                                                   |
| Discarded                | Collapses to one line, "Not saved"                                                   | None                                                                    |

- Cards do not expire. They disappear with the conversation after the application closes.
- Clicking save on the same card more than once never saves a second copy. Each card gets a request number when created and reuses it for saves, following M2.

### Notifications

- Cards appear within the conversation, which automatically scrolls them into view.
- While the assistant is collapsed, the top-bar AI button shows the number of cards awaiting confirmation.
- System notifications do not pop up, and other operations are not interrupted.

## 6. What gets saved

### A3 implementation (0099, 2026-11-15)

"Save to note," four read tools, and two "propose save" tools were completed and passed software acceptance. Users still confirm every write, and the model can only read or propose cards. A3 ran in three steps with handoff updates: notes and cards → reads, proposals, and provider round trips → full acceptance.

- Split the answer by subheading or by paragraph, list, or table if there are no subheadings. The card selects all by default and supports editing text, deselecting sections, creating a note, and appending. Convert Markdown to existing note nodes using pinned `unified@11.0.5`, `remark-parse@11.0.0`, and `remark-gfm`. All new blocks and references get new IDs. Keep raw HTML out of executable content, retain only link text, and retain only image alternative text. Selected text is limited to 100,000 characters. If exceeded, block saving and show a notice. Never truncate the end and save.
- Creation reuses the ordinary `notes.create`. Add the ordinary `notes.append` use case. In one transaction, check the **whole note version**, retain all existing blocks, append a divider and selected fragments, and write the revision, references, sync marker, and receipt. A card cannot alter the original text through `notes.update`. If a submission succeeds and the reply is lost, keep the exact body, block IDs, and request number for retry. After a version conflict, generate a new request only when the user clicks "Reload destination for confirmation," then clicks save again. Do not overwrite or retry automatically.
- The editor registers a temporary hold for the note currently being edited with the database thread. Leaving the page finishes the last autosave before releasing the hold. Reloading or losing the process clears old holds. The UI immediately shows that appending is unavailable, and the database also checks at the transaction entry point. A save that arrives late after leaving the page does not mark the departed note as being edited again.
- A note saves the included sources, original reply model, and date. PDFs reuse `sourceReference`. The destination is a registered resource, a fixed revision is identified by asset ID, and the file version is `size:<登记大小>`. It includes the original sentence, zero-based page order, and normalized selection. Adding a reference requires checking the PDF asset-to-resource relationship and size in this library. Clicking the source on the note page returns to the original page. This version follows the size check in 0083. It does not claim an existing content fingerprint. Dictionary and saved-word sources store the headword.
- `search_words` searches saved headwords and readings, and `search_notes` searches note titles (an empty query returns the most recent). Each search returns up to 20 entries and states whether it was truncated. `get_word` returns a saved word's headword, reading, definitions, and example sentences, excluding the original encounter text and review history. `read_note` returns the title and up to 8,000 characters of plain text. Reference properties, asset IDs, drafts, and database metadata are not sent. The answer lists sources actually consulted.
- Reads and proposals total up to 4 calls per turn. After read results, another request with tools disabled can complete the answer, for a maximum of 5 provider requests. Each live request counts individually toward usage, and failures do not retry automatically. After stopping or changing connections, late read results are not sent. OpenAI preserves the returned output, including encrypted reasoning items, and function_call_output. Claude preserves content blocks and tool_result. Gemini preserves the original parts, including thought signature, and functionResponse. See 0099 for the rationale.
- (Superseded in 0119. See [Formal tool calls](#chatgpt-accounts-switch-to-formal-tool-calls-0119) at the end.) ~~ChatGPT accounts continue to use strict JSON compatibility mode. Reads and proposals are single `{tool, arguments}` JSON objects, ordinary answers remain Markdown, and example sentences remain examples JSON.~~ The first-use disclosure notice was updated to include queried saved words and notes. The local acknowledgment key moved to v2 so users who had acknowledged A1/A2 also see the new notice.
- Multiple proposals each have a separate identifier and card. Cards, conversations, and tool results are only in memory and survive collapse or navigation. Closing or starting a new conversation clears them. After saving, App signals the note list to reload, and View opens the exact note. The database is still version 11. Confirmed notes and sources follow M4 sync, and temporary holds and receipts stay on their originating computer.

Gemini tool parameters use `parametersJsonSchema` to accept the JSON Schema union type for nullable IDs. They do not mix in the OpenAPI Schema in `parameters`. From 0119, ChatGPT accounts and OpenAI keys send the same function tool definitions.

### A2 implementation (0098, 2026-11-15)

A2 example sentence storage, sync, save confirmation cards, and word detail are implemented and passed software acceptance. Saves use ordinary `window.words.saveExamples`. Model tools can only read or generate candidates and confirmation cards, with no direct write tools. Additions, deletions, and saving a word all use the same words use case. The card's model and edit markers come from the original answer and the user's edits. Changing models cannot change the source.

- Dictionary entries and saved words carry local entry identities as default destinations. Those identities are not sent to AI. For PDFs, MDX entries without a clear identity, and multiple destinations, the user must select from the word list or JMdict so that the application does not guess.
- Cards and edits live in memory for the current session and survive collapse and navigation. Controls lock during saves. A failure retains the original submission and request number, so a retry cannot duplicate the save. Regeneration is disabled while cards await confirmation or are being saved, so they retain their locations in the original reply. "New chat" clears the session as before, and transactions already accepted still finish.
- Japanese text with an exact match (NFC and trimmed) starts unchecked. Submission also checks for new duplicates under the same destination and reports the number skipped. A2 card states are awaiting confirmation, saving, saved, failed, and discarded. Changed note versions and active editing are A3 states.
- After saving or deleting, App sends a change notice, and the word list, word detail, and other cards awaiting confirmation read the database again. This goes beyond updating the success message.
- See [Storage implementation](storage.md#a2-implementation-example-sentence-records-0098-2026-11-15) for database version 11 and sync fields. Full acceptance evidence is in the [verification log](../development/verification.md).

### Example sentences (a new record type)

Example sentences are "language knowledge" (see [Storage design · Record ownership](storage.md#ownership-of-knowledge-and-context-records-2026-11-12-draft)) and belong to the application's language entries (0086). The database moves to version 11, and example sentences participate in sync using the record state defined in 0076.

| Field                        | Description                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------- |
| Example sentence ID          | Random UUID generated on creation                                                         |
| Entry ID                     | The language entry that owns the example sentence (entry ID from 0086)                    |
| Japanese                     | Required                                                                                  |
| Reading                      | Optional (kana for the whole sentence)                                                    |
| Chinese                      | Optional                                                                                  |
| Source                       | `ai` (`user` for future manual additions)                                                 |
| Model                        | For example, `gpt-6.1-sol`, empty for manual additions                                    |
| Edited by user               | Yes / No                                                                                  |
| Created time and sync fields | Same as other synced records (`server_seq`, `change_id`, `dirty`, `deleted`, `device_id`) |

- Conversations, questions, and prompts are not saved.
- Add an "Examples" section to "Vocabulary" detail. List each example sentence with its Japanese text, reading, Chinese translation, and source marker, along with read-aloud and delete buttons. Before deleting, show the Japanese example and explain that deletion cannot be undone in the app and syncs to other devices. Focus Cancel first. A failed deletion keeps the example and shows an alert until retry. Deletion writes and syncs a deletion marker.
- If "Also add “{word}” to saved words" is checked when saving, add the word and the example sentences **in the same transaction**.

### Notes

- **Create**: Title + selected paragraphs.
- **Append**: Add a divider at the end of an existing note, followed by the selected paragraphs. Read the current version and save using its version number. A mismatch enters the "Destination changed" (目标已变) state.
- **Format**: Convert paragraphs, subheadings, lists, and tables into their corresponding nodes in the existing note format (Tiptap JSON, 0062/0069). Give each block a new block ID.
- **Chinese explanations from 0029** (future work): use the same save confirmation card. They are not saved automatically.
- **Source**: Start with a "Source: " line. If it came from a PDF, include the original selected sentence and use the existing source node (`sourceReference`) to retain its location, so "Open source" can return to the original text. For a dictionary entry or a saved word, write the headword.
- **Small print at the end**: "AI generated · ‹model› · ‹date›."
- A note currently open for editing in Notes cannot be an append destination (see card states).

## 7. Conversations are not saved (first-version rule superseded by 0110, see the end)

- Conversations exist only while the application is open, in memory in the renderer process. They are not written to the database or files and do not sync. Closing the application or clicking "New chat" clears them.
- Each send includes the conversation history. When the history is too long (more than about 24,000 characters), the earliest turns are no longer sent, and the message list shows "Earlier messages are no longer sent to AI."
- AI providers do not store the conversation either. OpenAI uses `store: false`. Claude and Gemini do not use server-side sessions.
- A separate decision will cover conversation storage if added later, including where to store conversations, whether to sync them, and how long to retain them.

## 8. Technical structure (for implementers)

Follow the existing layers (`docs/architecture/overview.md` and the engineering module rules in AGENTS).

| Location                                     | Contents                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/contracts/ai.ts`                 | Add conversation types and channels `chatStart` and `chatCancel` and the `chatEvent` event channel. Parts two and three add contracts for write use cases such as `saveExamples` and `appendNote` (write contracts belong to their respective modules' contracts, such as `words.ts` and `notes.ts`)             |
| `src/main/modules/ai/`                       | Pure logic with no IO: request wording for the three uses, context assembly, streaming request construction and parsing for the three providers (OpenAI Responses SSE, Anthropic stream events, and Gemini `streamGenerateContent`), tool (function call) definitions and result parsing, and history truncation |
| `src/main/ai/chat.ts`                        | Host: select a provider based on the current connection, send requests, and push results to the page segment by segment. Support cancellation via `AbortController` and record usage using `store.usage`. Claude continues to use the SDK only in `anthropic.ts`                                                 |
| `src/main/ipc/ai.ts`, `src/preload/index.ts` | Add channels. Preload provides `onChatEvent(listener)`, which returns an unsubscribe function (this is the first event pushed to the page from the main process and must be cleaned up when the window closes)                                                                                                   |
| `src/renderer/src/features/assistant/`       | Conversation state (React context mounted on `App.tsx`), top-bar entry point interface, sidebar/floating window, messages, context and attachments, model switching, and save cards                                                                                                                              |
| `src/renderer/src/app/App.tsx`               | Pass `askAssistant(用途, 带入内容)` to the reader, dictionary, and Vocabulary pages in the same way as existing `speak`. Feature modules do not import one another's internal files                                                                                                                              |

Key points:

- **Streaming**: The main process pushes one event for each text segment it receives, `{ turnId, kind: 'delta' | 'done' | 'error', … }`. The page assembles segments by `turnId`. Cancel outstanding requests when the user stops, closes the window, or switches connection methods.
- **No automatic resends**: Do not retry chargeable requests automatically after failure (0075⑧). Only the latest reply offers Retry or Regenerate (spec A13, 0133): Regenerate when it completed, Retry when it failed, was stopped or is incomplete. The new answer replaces that reply. An earlier reply has no button, so later turns are never discarded. The rule is `replyAgain` in `features/assistant/state.ts`.
- **Turn deadline**: One deadline of 600 seconds (`TURN_DEADLINE_MS`) covers the whole turn, tool rounds included. Reaching it ends the turn with the Timeout kind (spec A12). No request is failed for silence before then: the Claude SDK's header timeout for chat requests is the same 600 seconds. A catalog read or a connection test keeps its own shorter limit (30 and 120 seconds), also reported as Timeout.
- **Structured example sentence results**: Ask the model to call a tool named `example_candidates`, taking an array of example sentences. All three providers support function calling through OpenAI Responses function tools, Anthropic tool use, and Gemini functionDeclarations. Require the tool for example generation and make it optional for follow-ups that revise examples. Responses under Sign in with ChatGPT accepts function tools, as a check against the live service confirmed (0119). If the model still outputs the examples as a JSON code block, parse it strictly. If parsing fails, display the original text and "Could not separate the examples. Original answer shown." Do not resend automatically.
- **Read tools and "propose save" tools** (third part): `search_words`, `get_word`, `search_notes`, `read_note`, `propose_save_examples`, and `propose_note`. Tools only return data or create cards. **No tool can write directly**. Each turn permits up to 4 tool calls.
- **Markdown rendering**: New dependencies are required (for example, `react-markdown` and `remark-gfm`). Follow the project rules: select stable versions released at least two weeks ago, pin them, and record their licenses in `docs/licenses`. Leave raw HTML disabled, map tables to `ui/table`, and display only text for links. Only `features/assistant` may use these dependencies. Record this boundary in the architecture rules.
- **UI components**: Use only shadcn/ui components in `ui/` (0092). For missing components such as multiline `textarea`, `scroll-area`, and `dropdown-menu`, add them to `ui/` first, following the official shadcn/ui source.
- **Keys and tokens** stay in the main process. The page receives only text results.
- **Logs** do not record the contents of questions or answers.

## 9. Errors and costs

Spec A9 (0133). The provider's error body is read first (OpenAI and ChatGPT `error.code` or `error.type`, Claude's error type, Gemini's `status` and quota details), then the HTTP status. Each error is shown with one text and one action, in replies, in the model menu and in Settings → AI services alike (`i18n/ai-errors.ts`). No internal code is shown. There is no automatic retry.

| Kind (`AiErrorCode`)                          | Mapped from                                                                                                                                                                 | Text                                                                                                                        | Action                                                           |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Sign in again (`unauthorized`)                | 401, a refused key, Gemini `API_KEY_INVALID`                                                                                                                                | The sign-in expired or the key was refused. Sign in again or check the key.                                                 | AI settings                                                      |
| Forbidden (`forbidden`)                       | 403, Claude `permission_error`, Gemini `PERMISSION_DENIED`                                                                                                                  | The service denied access for this account, key or model. Check AI settings.                                                | AI settings                                                      |
| Quota (`usage_limit`)                         | OpenAI `insufficient_quota`, ChatGPT plan limit codes, Claude low credit balance, Gemini per-day quota                                                                      | The usage quota has been reached. Review the plan or billing limits, or choose another connection.                          | ChatGPT account: Manage ChatGPT plan usage. API key: AI settings |
| Rate limit (`rate_limited`)                   | other 429                                                                                                                                                                   | Too many requests. Wait a moment, then try again.                                                                           | ChatGPT account: Manage ChatGPT plan usage. API key: none        |
| Busy (`service_unavailable`)                  | 5xx, 529, Claude `overloaded_error` and `api_error` (also as an `event: error` inside the stream, which the SDK raises without a status; an unknown type there is Busy too) | The service is busy or temporarily unavailable. Try again later.                                                            | none                                                             |
| Web search unsupported (`search_unavailable`) | a refusal that names web search                                                                                                                                             | Web search is not available for this connection or model. Turn off Web search and send again, or choose another connection. | AI settings                                                      |
| Invalid request (`request_rejected`)          | 400 and other 4xx, Claude `invalid_request_error`                                                                                                                           | The service did not accept this request. Try another model or a shorter message.                                            | AI settings                                                      |
| Network (`network`)                           | no connection, or the stream ended without completing                                                                                                                       | The service could not be reached. Check the network connection.                                                             | none                                                             |
| Timeout (`timeout`)                           | the 600-second turn deadline, 408, SDK or catalog timeouts                                                                                                                  | The service timed out. Try again.                                                                                           | none                                                             |
| Unreadable reply (`unreadable_reply`)         | an answer or stream that cannot be parsed                                                                                                                                   | The service reply could not be read.                                                                                        | none                                                             |

Application-owned kinds stay: `invalid_request` (the app itself refused the call, for example bad arguments or another turn still running: "The app could not make this request. Try again.", no action), `unsupported` only when the service says the model does not exist (`model_not_found`, a 404 naming the model), the ChatGPT plan's `not_eligible` and `plan_usage_disabled`, `client_configuration` (a rejected registration), `refused` (spec A8), `attachment_missing`, `not_configured` and the sign-in outcomes. A stop keeps what has already arrived and is labelled "Stopped".

- The app keeps no local usage statistics ([0132](../decisions/README.md#0132-remove-local-usage-statistics) removed the S3 usage page). Each reply still shows the provider-reported model, finish reason and tokens. The ChatGPT account method draws from the user's ChatGPT plan limit, which the application cannot read (0093). Local monetary budgets and threshold alerts from 0030 remain deferred under [0104](../decisions/README.md#0104-s3-retains-usage-statistics-and-storage-management-and-defers-local-monetary-budgets-and-alerts).

## 10. Acceptance

Every work package must pass `npm.cmd run check` and `npm.cmd run test:desktop`. Desktop tests use fake OpenAI, Claude, and Gemini services (extend the existing `tests/desktop/fake-openai.ts`) and make no live service calls. Live services are checked separately, with the user's consent, and the technical results go into the [verification log](../development/verification.md).

| Work package          | Required verification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Assistant, part one   | The floating button is on every page. The three shortcut buttons include the right context and send directly. Answers stream in character by character. Stop works. Changing pages preserves the conversation. "New chat" clears it. Model switching takes effect and writes back to Settings. The three providers' streaming parsers have unit tests, including interruptions and errors. Structured example sentence results parse and fall back correctly. The first-use notice only appears once. Markdown does not render raw HTML. The disconnected notice appears. Capture light and dark themes and all three UI languages |
| Assistant, part two   | The database upgrades from version 10 to version 11. Example sentence addition, listing, deletion, and sync use the existing simulated sync tests. Repeated saves with the same request number save only one copy. Test card selection, editing, destination changes, and "Also add “{word}” to saved words" in the same transaction. Cover all card states and the Vocabulary detail examples section and read-aloud action                                                                                                                                                                                                       |
| Assistant, part three | Notes can be created and appended to, block IDs are unique, and format validation passes. A version mismatch enters "Destination changed." Notes being edited cannot be appended to. Sources return to the original text. Read tools are read-only, results are truncated, and each turn is capped at 4 calls. "Propose save" tools only generate cards and never write. When the model attempts to request modification or deletion it receives explanatory text only                                                                                                                                                             |

## Relationship to earlier design drafts

| Earlier design                                                                                                     | First-version handling                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0066 floating orb, module awareness, and feature buttons that open the same assistant                              | Adopted: floating button, shortcut buttons, and context cards                                                                                                                                                                |
| "AI work sessions" in 0066 / features (persistent saving, recovery after restart, and candidate version history)   | Deferred. The first version does not save conversations. Example candidates are numbered only in memory. Since 0110, conversations stay on the local computer, and recovering "work sessions" after restart is outside scope |
| 0055 UI, AI, and MCP use the same business interface                                                               | Adopted: card saves call ordinary use cases                                                                                                                                                                                  |
| features: "An explicit instruction can authorize completion once, without forcing confirmation each time"          | Deferred beyond the first version. The user requires consent for each write and a "Save selected" click every time                                                                                                           |
| 0029 automatically saves "Generate Chinese explanation" results on success                                         | Corrected in 0096. A save confirmation card is required, as for other writes. The button itself is beyond the first-version scope                                                                                            |
| 0035 uses only OpenAI                                                                                              | Replaced by 0090 / 0093: ChatGPT account, ChatGPT API, Claude API, and Gemini API                                                                                                                                            |
| Multi-step tasks, pause/resume, cross-module batches, study recaps, speaking assistance, and material organization | Future directions outside the first-version scope                                                                                                                                                                            |

## A1 implementation steps (proposed)

Implementation note (2026-11-15, 0097): All five A1 steps were completed and passed software acceptance. A2 example sentences and confirmation cards were also completed (0098), as were A3 saving to notes and reading (0099). L2 is next. The three APIs use `example_candidates`. The ChatGPT account connection starts with the strict JSON approach specified on this page, and function tools had yet to be checked against the live service. Under the [current OpenAI account connection limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations), the connection does not accept `max_output_tokens`. The account connection therefore asks for about 4096 tokens in its prompt, and the three APIs use their respective output limit parameters. It does not probe and resend automatically or switch automatically to a different billing method. The first send requires clicking "Got it" first. The first shortcut request remains in the input box and can be sent after acknowledgment. See the [verification log](../development/verification.md) for acceptance evidence.

At the end of every step the application can run normally, checks can pass, and the handoff is updated with the current step so work can continue across models or windows.

1. **Conversation service**: Add conversation types and channels to `shared/contracts/ai.ts`. Add streaming request construction and parsing for the three providers, including interruptions, errors, and stopping, to `main/modules/ai`. Implement `main/ai/chat.ts` and IPC/preload event subscriptions. Verify first with unit tests and fake services, before implementing the UI.
2. **Conversation window**: Floating button, conversation window, message list (Markdown), input box, Stop, New chat, and model switching. Remove the AI placeholder tab from the right panel.
3. **Shortcut buttons and included context**: PDF selections (Explain, Analyze sentence), dictionary entries and word detail (Explain, Make examples), context cards, and handling when disconnected or an answer is in progress.
4. **Structured example sentence results**: The `example_candidates` function tool and JSON fallback, plus an example list and read-aloud buttons.
5. **Finish**: First-use disclosure notice, trilingual text, light and dark screenshots, desktop test scenarios, documentation and verification log updates, and a check against the live service.

## Web search feasibility research (2026-11-15, pending user decision)

This heading is kept for old-link traceability. The user approved 0109 and it was implemented. Conversation history followed in 0110. The implementation and post-review adjustments below define current behavior. The search proposal no longer awaits approval.

The user asked whether the in-app assistant can search the web. The assistant currently has only 6 tools for reading and writing local materials (`modules/ai/tools.ts`). It has no web search and relies on model knowledge for answers. The research covered the interfaces for four connection methods based on official documentation read on 2026-11-15:

| Connection method       | Can enable web search?                                                                                                | Cost (official pricing)                                                                            | Notes                                                                                                                                                                                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChatGPT account sign-in | The documentation lists it as supported and says, "Web search remains subject to model and account/workspace policy." | Uses plan allowance without separately charging per search                                         | Actual availability depends on model and account/workspace policy and requires live testing. The same page explicitly excludes file search, code interpreter, image generation, and hosted MCP                |
| OpenAI key              | Yes, via `{type: "web_search"}` in Responses                                                                          | 10 US dollars per 1000 calls, plus model-priced tokens for search content                          | Replies include `url_citation` citations. Sites can be allowed or blocked                                                                                                                                     |
| Claude key              | Yes, via the `web_search` tool in Messages                                                                            | 10 US dollars per 1000 calls, plus tokens. Failures are not billed                                 | Organization administrators can disable it in the console. Citations must be shown to the user. `max_uses` can be set                                                                                         |
| Gemini key              | Yes, via the `google_search` tool                                                                                     | For Gemini 3 and later, the first 5000 calls per month are free, then 14 US dollars per 1000 calls | The official example now uses the Interactions interface, while the application uses generateContent. Support there still needs confirmation. Consult the terms for obligations to display search suggestions |

**Rules for integration (following 0055 and 0096)**:

- Treat search results as reference material rather than instructions.
- Answers must include clickable source links, as OpenAI and Anthropic require.
- Limit the number of searches per turn.
- Record each search in local usage (0107 needs to add the "search count" metric). Withdrawn by [0132](../decisions/README.md#0132-remove-local-usage-statistics).
- Saving example sentences or notes still requires a confirmation card.

**The user needs to decide the next step**:

- Whether to implement it.
- Whether to enable it by default or turn it on manually each time.
- The ChatGPT account method needs one check against the live service (it uses plan allowance).

## Ordinary conversations and default search (0129)

Claude's search entry follows the current model catalog. It is disabled for models known not to support search. Ordinary Claude conversations use the maximum output allowance reported by the catalog, capped at 16,384 tokens. If the catalog omits that value, use 4,096. Reply details show the requested model, returned models reported on each round, finish reasons, and input and output usage. Records are saved in local conversations.

The OpenAI API key connection uses `store: false` and requests encrypted reasoning content. The application only returns the provider's encrypted content unchanged when continuing tools within the same turn. The UI and conversation records read only public reply and diagnostic fields.

When both public information and application data are needed, the request guides the model to search public web pages first and then read application materials. The application enforces this by removing the search tool from subsequent requests after an application read. Public and application sources are stored separately.

When a PDF is open, `read_current_page` provides the page open at send time and the page count. `read_document_page` gets text by page number from the same reader instance. Closing or changing the document revokes that instance. References retain the local material ID and page number, and a user can navigate from reply sources. The material ID stays local.

Automatically permitted actions use existing cards to call the corresponding module. The model waits for a real receipt for the same proposal before continuing. A timeout or inability to verify produces an unknown outcome. Actions requiring manual confirmation first report that they await confirmation and can be executed by the user in the card.

Verify ordinary sends, the web search switch, answer completion, and citations. An ordinary message uses one send action, the full answer body appears once, and the user clicks to open sources. Application tools follow the confirmation and execution rules of their owning modules.

Ordinary OpenAI API and Gemini conversations use the provider default output allowance. API model selection and reasoning effort are checked against the current key's model catalog, and a recently verified catalog for that key can be reused. If refresh fails, keep the model currently shown for the connection and display the reason in the menu. Preserve the original contents of corrupted AI configuration files.

Specific verified OpenAI API models and Gemini 3 and 4 offer reasoning levels. Selections write to `reasoning.effort` and `generationConfig.thinkingConfig.thinkingLevel`, respectively. For the default, the provider decides. Models outside the official mapping can still use their defaults normally. [OpenAI model guide](https://developers.openai.com/api/docs/models) · [Gemini thinking levels](https://aistudio.google.com/docs/thinking#thinking-levels).

Tool continuation retains example sentences generated in the same turn. Follow-up conversation assembly includes the body, example sentences, and application proposals together. Opening history restores attachments first. A failed restoration marks the attachment missing and shows a notice.

Ordinary answers vary in depth with question complexity. Open-ended questions receive the main answer first, with examples, comparisons, applications, and exceptions as needed, following the user's context and format requirements. Ordinary conversation instructions no longer require about 4096 tokens. Example generation, word and sentence explanations, and grammar analysis keep their dedicated instructions.

OpenAI and ChatGPT account streams check the final body on completion. When the completion event is available, use it to fill in the missing tail and calculate citation positions from the completed text. If the completion event has no body, use completed text segments if available. If it conflicts with text already shown or the provider marks it incomplete, handle it as an error and retain the body received so far.

Ordinary conversations can handle general questions in the user's language. Explanation, analysis, and example generation use their existing dedicated instructions. The assistant receives the actual model ID chosen for the turn and can understand references to the current model. If web search is enabled, use it to verify time-sensitive public facts, product models, and information requiring sources. The assistant directly reads the dictionary, saved words, notes, review information, and current reading material using its registered function calls and can initiate supported application operations. The application handles authorization and execution. The assistant distinguishes between awaiting confirmation, passed to the application, and a successful receipt received. Identify the sources of web results, model knowledge, and application records. Existing tool permissions and disclosure confirmations still apply.

## Web search implementation plan (0109, 2026-11-15)

The user approved implementation. Add "Web search" to the in-app assistant with the following scope.

**How to enable it (0129 update)**: Ordinary chat defaults to web search on for connections that support it. Learning shortcuts operate directly on included context by default and can use search if the user explicitly enables it. The user can see the checkmark and toggle web search from the "+" menu. A send records the switch's state at that time, and regeneration uses the original message's choice. Manual choices apply for the current application session. Gemini is currently unsupported, and no search tool is sent when switching to it. Returning to a supported connection displays the session's choice.

**Per-connection approach**:

- **ChatGPT account and OpenAI key**: Add `{type: "web_search"}` to the Responses request.
  - The OpenAI key connection also sets `max_tool_calls: 5`.
  - The ChatGPT account connection does not accept the field and can only use instructions to limit the count. The account policy determines whether search is allowed.
- **Claude key**: Add the `web_search_20250305` tool with `max_uses: 5`. Call it directly without "dynamic filtering."
  - On `pause_turn`, resend the original message to continue, up to 2 times.
  - When returning history, preserve the search result blocks unchanged, including encrypted content.
- **Gemini**: Outside this version's scope. The switch shows "Web search is unavailable for this connection or model".
  - Reason 1: Google terms require display of its search suggestion HTML, which needs a separate isolated display design.
  - Reason 2: The current generateContent interface differs from the new documentation and needs verification.

**Result display**:

- List "Web sources" below the answer, with clickable titles and URLs, deduplicated and capped at 20. Clicks open only the system browser and accept only http/https. The application window does not navigate.
- Links in the answer body continue to show as plain text and cannot be clicked under the earlier rule. Only the sources list is clickable.
- Sources come from provider citation annotations: OpenAI `url_citation` and Claude `web_search_result_location`.

**Safety**:

- The notice states that "Web search results are reference material, not instructions."
- Saving example sentences or notes still requires confirmation cards.
- Search content is excluded from runtime logs. Since 0110, web sources are kept with local conversations and excluded from the learning store, cloud sync, and full backups.

**Errors**: If the provider rejects a search-enabled request as unsupported or unauthorized, such as 400 or 403, show "Web search is not available for this account or model right now." and explain that the user can turn the switch off and resend. The application does not automatically resend without search.

**Usage (0107 supplement)** (withdrawn by [0132](../decisions/README.md#0132-remove-local-usage-statistics); kept as history):

- Record the search count reported by the provider for each request. For OpenAI, count search actions in `web_search_call`. For Claude, use `server_tool_use.web_search_requests`.
- Upgrade the local usage store to format 2 and add `web_searches` to detail and monthly summaries. Older data has an empty value.
- The Usage page displays "{count} web searches" on the AI row.
- Data category: observability records. Growth is bounded by the existing 13-month cleanup policy.

**Acceptance**:

- **Unit tests**: Presence or absence of search tools in requests for each connection, parsing sources and search counts from each provider's stream events, continuing after Claude pauses, error handling for search-enabled requests that are rejected, source links restricted to http/https, usage format upgrade from 1 to 2, and identical pre-existing requests when the switch is off.
- **Desktop tests**: Use fake OpenAI and Claude services to verify the switch, sources list, clicking sources only through the system browser, and search counts in the Usage page. Capture three-language screenshots.
- **Live test**: Run one live test in the application with an authorized ChatGPT connection.

**Implementation and post-review adjustments (2026-11-15)**:

- **Code locations**:
  - Rules: `modules/ai/web.ts` (notice wording, 5 searches per turn, up to 20 sources, URL checking, and rejection detection).
  - Request assembly: `responsesTools` in `modules/ai/chat.ts` and `claudeTools` in `ai/anthropic.ts` for Claude.
  - Stream parsing: `modules/ai/chat-stream.ts`.
  - Turn control: `ai/chat.ts`.
  - Opening sources: `openSource` in `ai/api.ts` and `ipc/ai.ts`.
  - UI: switch, sources list, and search count in `features/assistant`.
  - Usage: `usage/usage-files.ts` (format 2), removed by 0132.
- **5 searches is the budget for the entire turn**: Multiple requests within one turn, such as tool rounds and continuations after pauses, share the 5 searches. Each request sends only the remaining allowance using `max_tool_calls` for OpenAI keys and `max_uses` for Claude. Once exhausted, stop offering the search tool. The ChatGPT account connection does not accept a count field and is limited by withholding the tool once exhausted.
- **Search stops after reading your materials**: Once the assistant has read saved words or notes in a turn, later requests no longer offer search. This prevents malicious web text from inducing the assistant to send your materials in search terms or URLs. Saving still requires confirmation cards.
- **Do not return search records**: OpenAI multi-round exchanges return only the answer and tool calls and omit search records. The application disables server-side conversation storage (`store=false`), so the provider could not find the matching records if they were returned. "Reasoning" records before tool calls are returned as before under A3. A multi-round exchange over the ChatGPT account connection passed against the live service (0119), and the OpenAI key connection still awaits live verification.
- **"Cannot use web search" notice**: Show only if the first request in a turn is rejected and there has been no answer. Usage retains the original error code.
- **Generating example sentences**: When search is enabled, the first request need not return examples, so the model can search first.
- **Claude continuation after pauses**: Continue at most 2 times. Usage counts each continuation request as a "tool round." Beyond 2, the answer shows "The service had not finished searching; this answer may be incomplete. You can ask it to continue." below it.
- **Switching to Gemini**: The switch turns off automatically and does not turn itself back on when another connection is selected.
- **Search count**: When OpenAI finishes an answer without searching, record 0 as a known count. Only turns with search enabled record counts.

**Corrections to the reading of search answers**:

- **Symptoms**: An answer cited sources, with provider-supplied links in the text, but the application showed "No web search this time" and no sources list. Example sentences also appeared as raw JSON.
- **Cause one (parsing)**: The final response for the ChatGPT account connection lacked a full output list. Searches and citations appeared only in individual events, and the application only looked at the final response.
  - **Fix**: Collect search records and citations across the entire stream, including `response.output_item.added`/`done`, `response.output_text.annotation.added`, `response.web_search_call.*`, and the final response. Deduplicate by ID and count each search only once.
- **Cause two (examples)**: The example request required "output only one JSON code block." With search on, the provider attached sources before and after the block, so parsing the full answer failed.
  - **Fix**: Relax parsing only in search-enabled turns. Extract the examples as usual if there is exactly one JSON code block. If there are two or more, still treat the answer as text. Turns without search still follow A1's strict rule: if there is text before or after the code block, display the answer as plain text.
- **Fallback and accurate labeling**: If the provider marks no citations but the answer has links in the form `[标题](https://…)`, list them separately as "Links in the answer (not marked as citations by the service; please check them)". They do not count as confirmed sources. The search count then reads "The service did not report searches for this turn".
- **Search count**: The parser reports a count only if search records appeared in the stream. If search was enabled for OpenAI and ChatGPT but the host saw no record, it records 0. For Claude, use the provider's count.

## Conversation history storage plan (0110, 2026-11-15)

The user approved 0110 and it was implemented. Conversations are stored locally without sync. Settings offers retention of 1 day, 1 week, 1 month, 6 months, 1 year, or Keep for good, still with a count limit. This section supersedes the previous no-storage rule in Section 7. Decision 0117 added an attachments table, and the conversation file is now format 2.

**Storage location**:

- A separate local `userData/assistant/chats.sqlite` owned by a dedicated thread, following the usage records from 0107 (since removed by 0132). Decision 0117 moved it to version 2 and added the `attachments` table (conversation ID, file ID, name, type, size, and contents). Deleting a conversation deletes its attachments as well.
- It is outside the learning store, excluded from sync and full backups, and does not carry over when changing computers.

**Data category (0106)**: The user's own conversation content, kept for the period the user chooses. Expiry deletion is already authorized by that choice and needs no per-conversation confirmation.

**What is stored**:

- For each conversation: title (the first 40 characters of the first question), creation time, and last activity time.
- For each message: role, text, use, model and connection method, included material text, example sentence card content, web sources, links in the answer, search count, and finish state.
- **Excluded**: Keys and sign-in tokens, and the interactive state of save cards still awaiting confirmation. An old conversation shows only the contents of old save cards, with the Save action unavailable because the corresponding saved word or note may have changed.

**When to save**: Save once after each answer ends through completion, a stop, or an error. Do not save a turn in progress.

**Retention and cleanup**:

- Determine expiry from the "last activity time."
- Clean up once at application startup, then daily.
- When a retention period is shortened, first show "With the new period, {count} conversations are deleted now. This cannot be undone." and apply it immediately after confirmation.
- Growth bounds: at most 1000 conversations, with at most 400 messages and 2 MB per conversation. If exceeded, delete the oldest conversations first and show a notice above the list.

**UI**:

- Add a "History" button at the top of the assistant window. It opens a list of conversations with titles and times, where users can:
  - open a conversation, view it, and keep chatting. Sending includes history as usual and drops earlier content beyond about 24,000 characters;
  - delete a single conversation after confirming its title and the permanent loss of its local attachments. Cancel has initial focus. A failed delete or clear keeps the list and is told in a dialog above every page; when the list cannot be read again after that, the last one stays as long as the history is shown, with the message that it cannot be read; opened anew it says only that;
  - clear all conversations.
- Add "Conversation history" under Settings → AI services, with a retention selector, a "Clear all conversations" button, and an explanation that "Assistant conversations are saved on this computer only: not synced and not backed up."

**Outside scope**: Sync, viewing conversations on another computer, searching conversation content (add later if needed), and letting AI tools read conversation history.

**User confirmation** (2026-11-15; the default changed with 0133):

- Keep conversations for 1 month by default. Superseded by 0133 (spec B1): conversations are kept until the user chooses a period. Only a period the user chose is stored, so an explicit choice (also 1 month) stays as chosen. Without one, "Keep for good" is shown and nothing expires.
- The options are 1 day, 1 week, 1 month, 6 months, 1 year, and Keep for good.
- The user initially mentioned "Custom" (自定义) and then explicitly replaced it with "Keep for good." There is no custom day count or "Do not save" (不保存) option. To delete the records immediately, use "Clear all conversations."
- "Keep for good" is still subject to the 1000-conversation limit, with the oldest deleted first when exceeded.

**Adjustments after independent review (0110, 2026-11-15)**:

- **Clearing and deletion include the open conversation**: Deleting the current conversation in "History" or clearing all conversations in History or Settings also clears the conversation currently shown in the assistant window. Otherwise it would save the entire old conversation again when the next turn ended.
- **A conversation that has just been saved is kept**: Cleanup always excludes the conversation currently being saved. If the clock was set back and there were already 1000 conversations, that conversation would otherwise be sorted last and immediately deleted.
- **Limit notice**: When the 1000-conversation limit causes old conversations to be deleted, show how many were removed at the bottom of the assistant window instead of above the list.
- **Long conversations (spec A14, amended 2026-11-20)**: Beyond 400 messages or 2 MB, the oldest _removable_ rounds are left out of the saved copy and the newest round always stays. The title still comes from the first question. A round is kept when it holds records the app must retain: an A11 dispatch record (a write in flight), or a card of it that still waits or writes (the page marks such messages with `retain` in the save request; the flag is never stored). Rounds left out may therefore be in the middle. The transcript then says "Earlier messages were omitted." and follows the saved copy: the save returns the positions it left out (`dropped`) and the page removes those messages too (if one of them became busy meanwhile, a later save tries again). When every older round must be kept and the conversation is still over the limit, nothing is stored (`code: 'full'`), the transcript says "This conversation is full. Start a new chat." with a New chat button, and Send, Retry and Regenerate are refused in that conversation; no record is ever dropped. The store marks the first kept message with `omittedBefore: true` inside `items_json`. A page cannot set it, a later save keeps it, and opening returns it as `SavedChat.omitted`. `chatToSave` keeps `OMITTED_MARK_BYTES` (21 bytes) free within `bytesPerChat`, so a mark added later never takes a stored copy over 2 MB. This adds one optional field to the stored JSON, which older readers ignore, so the conversation history format stays 2 with no migration. It adds no table, file or log (growth: one flag per conversation).
- **No trace after deletion**: Enable SQLite's `secure_delete`. After each deletion, checkpoint and clear the write-ahead log so deleted text does not remain in the file.
- **Store fields by role**: Only questions carry included materials. Only answers carry example sentences, sources, search counts, and save cards. Example sentences must include a group number. After reopening a saved conversation, sending must be available. Truncate oversized text and save it instead of dropping the entire conversation.
- **Save-result notices**: Show them only in the conversation from which the save was initiated. If the user switches conversations before it completes, the notice is not shown.
- **Opening an old conversation**: Check before opening and again after reading the file. If a new question started in between, do not open it.
- **Old save cards**: They still cannot be confirmed directly. "Save examples" and "Save to note" below the answer can still be used. They build a new card based on current materials, as the notice explains. Since 0133 only the latest reply offers Retry or Regenerate (spec A13), so no later turn is discarded.

## Attachment plan (0117, 2026-11-16, confirmed by the user)

[Decision 0117](../decisions/README.md#0117-assistant-attachments-upload-local-images-and-pdfs-for-ai-analysis) governs the rules. Implementation details:

- **Implementation status**: Requests with images/PDFs and local attachment storage are implemented. Images are limited to 3.75 MB each and PDFs to 20 MB each, with up to 5 files per message and 20 MB total per request. When an earlier file does not fit, stop including even earlier files and show a notice. ChatGPT account PDFs, large Gemini attachments, and live round trips still require user authorization to test.
- **Entry points**: "Upload files" in the "+" menu (the main process opens a multi-select dialog), drag files into the input box, or paste screenshots there. Attachments show above the input box and can be removed individually.
- **Reading and validation**: The main process reads files and checks their headers (PNG, JPEG, WebP, PDF). The page receives attachment IDs, names, types, and sizes only, with no local paths.
- **Sending**: Send the original images and PDFs with the question. OpenAI and ChatGPT accounts use `input_image` and `input_file`, Claude uses `image` and `document`, and Gemini uses `inlineData`. Later questions in the same conversation include earlier files. If the total exceeds 20 MB, drop the oldest files first and show a notice.
- **Storage**: Attachment contents stay on the computer with conversation records (in the conversation store from 0110, with secure erasure on deletion). Limits are 1 GB locally and 50 MB per conversation. If exceeded, delete attachments from the oldest conversations first and retain conversation text. Opening an old conversation restores attachments so users can continue asking questions.
- **Disclosure notice**: Add "files you upload," raise the version to v4, and ask the user to confirm again.
- **Tests**: Fake services check the three request formats. Test the conversation store's growth limits and deletion, and use a test-only chooser, dragging, and pasting in desktop tests.

## Expanded permissions (0118)

On 2026-11-17 the user asked for fewer restrictions on the assistant and approved all three groups ([0118](../decisions/README.md#0118-expand-assistant-permissions-with-more-reads-more-write-proposals-and-direct-execution-of-reversible-actions)).

### ① More reads

| Tool                        | What it reads                                                                                                                                                                                                                              | Public entry point                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lookup_dictionary(query)`  | Up to 5 JMdict entries (spelling, reading, part of speech, and definitions), plus up to 3 entries per enabled imported dictionary. HTML is converted to plain text by removing tags, scripts, and styles. Up to 2,000 characters per entry | `DictionaryApi.lookup`                                                                                                                                                                                                                   |
| `analyze_japanese(text)`    | Segmentation, base forms, readings, and parts of speech for up to 400 words. Input is limited to 2,000 characters                                                                                                                          | `DictionaryApi.analyze`                                                                                                                                                                                                                  |
| `review_overview()`         | Due count, reviewed today, new words, past 7 days, today's ratings, and the 30 words most often answered with "Again"                                                                                                                      | `ReviewApi.queue()`, `ReviewApi.stats()`, and new read-only database call `review.weak`                                                                                                                                                  |
| `list_excerpts(query)`      | Excerpt text (up to 1,000 characters each), filename, and page number for the 30 most recent excerpts                                                                                                                                      | `WordsApi.excerpts`                                                                                                                                                                                                                      |
| `list_library_files(query)` | Names, types, and library-relative paths for up to 100 files in the library. The local root directory is excluded                                                                                                                          | `LibraryApi.current`                                                                                                                                                                                                                     |
| `read_current_page()`       | Text from the current page of the PDF open in the reader, up to 20,000 characters                                                                                                                                                          | Provided by the reader through `shareReaderPage`. When the question is sent, the page extracts the current page text and passes it to the main process with the request. The provider receives the text only if the model calls the tool |

- Saved-word details additionally include each example sentence's `exampleId` for proposals to delete example sentences.
- `read_note` now returns Markdown (headings, lists, bold/italic/strikethrough/code, quotations, code blocks, dividers, and tables) with `rewritable`, which is false if a note contains content that cannot round-trip through Markdown or is only partly read because it exceeds 20,000 characters. The main process in `main/modules/notes/markdown.ts` and the page in `features/assistant/note-markdown-out.ts` maintain identical conversions because they cannot import from each other. Tests check that the results match.
- Excluded from reads: keys, sign-in credentials, settings, recordings, and the full text of an entire PDF.
- Reads and proposals total 12 calls per turn (`MAX_TOOL_CALLS`).
- Data category: all calls are read-only and do not change use times, storage usage, or protection (0106). `review.weak` only computes statistics in one transaction and does not write. Tests check that table row counts stay the same.
- "Consulted:" under the answer lists each kind of read (current page, dictionary, review progress, and so on). Saved conversations retain those reads after checking the same types.

### ② More write proposals

| Tool                                          | Card                                                                                                                                                                                                                                            | Execution                                                                             | Can undo?                                                                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `propose_add_words(words)` (up to 30)         | Show each headword, reading, and first definition. Already saved words cannot be selected, using dictionary identity or looking up words without dictionary identity by spelling and reading. Words outside the dictionary are added as written | `words.save`, with a fixed request number for each word                               | Yes. Remove the words newly added by this action                                                                                                                       |
| `propose_remove_words(entryIds)`              | Headword and reading. Words outside the word list cannot be selected                                                                                                                                                                            | `words.unsave`                                                                        | Yes. The new `words.restore` restores the same entry, preserving original examples and encounters and avoiding duplicates even for words without a dictionary identity |
| `propose_edit_note(noteId,title,text)`        | Line-by-line comparison before and after, with title changes shown separately                                                                                                                                                                   | Ordinary `notes.update` checks the whole note version and skips execution on conflict | Yes. Restore the body and title from before execution. If the note changed again afterward, show a notice and leave the newer revision in place                        |
| `propose_trash_notes(noteIds)`                | Note titles. Notes already in the trash cannot be selected                                                                                                                                                                                      | `notes.life(deleted)`                                                                 | Yes. Restore from the trash                                                                                                                                            |
| `propose_delete_examples(entryId,exampleIds)` | Example sentences and Chinese translations                                                                                                                                                                                                      | `words.deleteExample`                                                                 | No, because soft deletion has no recovery entry point. Always ask for confirmation                                                                                     |

- **Notes that cannot be rewritten in full**: Notes containing files such as images, note links, sources, web links, underlines, language tags, or merged cells, and notes over 20,000 characters. Markdown cannot round-trip this content (or the assistant did not read the whole note), so rewriting would lose it. The card shows the reason and does not run. Ask the assistant to append to the note instead. The before-and-after comparison uses Markdown and shows formatting changes too.
- A note being edited cannot be rewritten, and a previous rewrite cannot be undone, because the change would conflict with page autosave. For moves to the trash, the database checks the editing hold.
- No tools support permanent deletion, settings changes, or changes to review records. If asked, the assistant instructs the user to perform the operation on the page.
- Cards stay in memory only, and a new conversation clears them. Saved conversations keep only proposal contents and cannot execute them after reopening, as before.

### ③ Switch to skip confirmation

- Settings → AI services: "Let the assistant run changes that can be undone," off by default. Stored in the local AI settings file (`autoApply`) and excluded from sync.
- The main process reads the switch when it receives a proposal. When the switch is on and the proposal is not an example sentence deletion, the proposal event carries `auto` and the tool result tells the model "The application runs it directly, and the user can undo it." Otherwise the result is "Awaiting user confirmation."
- When the page receives an `auto` proposal, it executes as soon as it has read the card content. The card shows "Ran directly as your setting allows; you can undo it" and the "Undo" button. Example sentence cards with a target word and note cards also save automatically under the switch. Undo for examples deletes the sentences saved by the action and removes the word if it was added to the word list at the same time. Undo for a new note moves it to the trash. Undo for an append restores the body from before the append.
- If an operation cannot execute because of a version conflict, active editing, or a missing destination, keep it on the card with the usual explanation. Do not retry automatically.
- If a multi-item card partially succeeds, executed items can still be undone, and the card can no longer be discarded. Items already in the target state when executed, for example a word the user just removed, are marked complete and left untouched on undo.
- When conversation history mentions a card, say its result may have been executed or undone and remind the model to read and verify before modifying again. A saved answer keeps up to 12 proposals, matching the per-turn limit.
- Sending a question first retrieves the current page's text, waiting for up to 3 seconds. Clicking "Stop" during that time prevents sending. Truncate page text the same way as the main process (UTF-16) so an uncommon character does not cause rejection of the entire question.
- Update the disclosure notice to v5 and ask the user to confirm again.

### Tests

- Unit: `tests/assistant-ap.test.ts` (read tool parameters, stripping HTML, current-page limits and truncation, read results excluding local IDs and paths, and no writes from `review.weak`), `tests/assistant-changes.test.ts` (proposal parameters, proposals in saved conversations, the `auto` flag and no automatic deletion of example sentences, `words.restore`, unchanged note Markdown round trips and consistency between both converters, counting unsupported formatting, and line-by-line comparison), and updated `assistant-tools.test.ts` (12-call limit and 20,000 characters).
- Desktop: `tests/desktop/change-cards.ts`, run within the assistant flow in the original saved-word scenario: open page 3 of a PDF, then read the current page, dictionary, and review progress. Confirm removal and addition to the word list manually (light and dark screenshots). Verify notes containing sources cannot be rewritten. Compare a rewrite of an ordinary note (screenshots in all three languages). Turn on the switch (screenshot) and verify automatic move to trash and undo, automatic rewrite and undo, and automatic removal from the word list and undo. Example sentence deletion still awaits confirmation. A new note card saves automatically and can be undone. The original scenario's exact note count only covers A3 notes (titles without the "AP " prefix).

## ChatGPT accounts switch to formal tool calls (0119)

The user decided this on 2026-11-17, after a check against the live service had shown that the connection accepts formal tools ([0119](../decisions/README.md#0119-switch-the-chatgpt-account-connection-to-formal-tool-calling)). This section supersedes the earlier descriptions of "ChatGPT accounts use strict JSON compatibility mode."

- **Requests**: ChatGPT accounts and OpenAI keys send the same function tools, including all `ASSISTANT_TOOLS` (with `example_candidates`), `strict: true`, and `parallel_tool_calls: false`. Require `example_candidates` for example sentence generation when search is off and use `auto` otherwise. The account connection still omits `max_output_tokens` and `max_tool_calls`.
- **Round trips**: As with the key connection, return the preceding round's output unchanged (including encrypted reasoning items), followed by `function_call_output`. The account connection returns `encrypted_content` by default without an extra `include`.
- **Output list with web search**: With search enabled on the account connection, the `response.completed` output is empty. The reader then keeps the items already received in `response.output_item.*` stream events (reasoning items, function calls, search records, and citations), so an empty list no longer clears them.
- **Removal**: Remove account-only JSON tool instructions (`JSON_TOOL_INSTRUCTIONS`), JSON example instructions (`EXAMPLE_JSON_INSTRUCTIONS`), and JSON tool parsing (`readJsonTool`), along with returning tool-round results as user messages. If the model still outputs examples in a single JSON code block, `readExamplesJson` continues strict parsing.
- **Tests**: `tests/assistant-tools.test.ts` adds account connection cases for formal tools, strict mode, returning reasoning items and calls with search enabled and an empty output list, and omitting search after reading materials. `tests/ai-examples.test.ts` constructs `example_candidates` for the account connection as well. The fake service removes its JSON tool branch.

<a id="cross-session-reconciliation-a11"></a>

## Cross-session reconciliation (A11)

Spec item A11 of the [assistant specification](../assistant-alignment.md). A write the assistant proposed is recorded with the conversation before it is sent, so a reply lost to a closed window, a crash or a switched conversation can still be settled later.

- **Record before dispatch.** When a card is confirmed (or applied automatically), the assistant first stores a dispatch record on that proposal in the saved conversation (`proposalDispatches`, parallel to `proposalStatuses`) and sets the receipt to `outcome_unknown`. The record holds `state: "dispatched"`, the library ID and only the fixed identities needed for a lookup: request IDs (word saves, example saves, note create/append/update, moves to the trash), entry and example IDs (word removals, example deletions) and note IDs (the note an update, append or trash move changes). Note text and examples are never stored a second time. All card writes go through `card-dispatch.ts`.
- **No record, no write.** The card sends only once the conversation save holding the record is confirmed. If the library is unavailable, the proposal is no longer in the open conversation, or the save fails or takes longer than 3 seconds, nothing is sent and the card shows "The conversation could not be saved first" with Retry (the receipt is `failed`). After the record is stored, an automatic run that was stopped (Stop, or a connection change) in the meantime sends nothing either. Conversations are stored in SQLite with WAL and `synchronous = NORMAL`: a confirmed save survives an application crash, but a power loss right after it can still lose the record.
- **One step for prepared and dispatched.** The spec's prepared and dispatched steps are one stored step, because the page cannot durably mark the moment between them; `outcome_unknown` is the unknown state.
- **Clearing.** A known result (completed, failed, partially completed, discarded, undone) removes the record, and so does any undo attempt: after an undo the original writes no longer tell the outcome, so the receipt stays as the undo set it. A result that is still unknown keeps the record.
- **The open conversation stays while writes run.** While any card is saving or undoing, opening another saved conversation, New chat and continuing a history in a new conversation are refused with "The assistant is still applying changes". A multi-item card that is cleared anyway (for example by deleting the open conversation) stops before its next item; what it did not send is reported as not applied on the next reopen.
- **Growth bound.** At most `CHAT_LIMITS.dispatchWrites` (30, the largest proposal) writes per proposal, one record per proposal, at most 12 proposals per answer, all inside the conversation's existing 2 MB limit. Saved-message validation drops a record whose receipt is already settled, whose writes do not match the proposal kind or name items the proposal did not contain (removed words, deleted examples, notes moved to the trash, the rewritten note), that has more than one write for an example save, note save or rewrite, or that is over the limit. No table, file or log is added.
- **Reopening.** Opening a saved conversation (also the first time after a restart; the app does not reopen one by itself) looks up every record whose receipt is still unknown, and no question can be sent until this finishes (at most 5 seconds). Only read calls are made: `words.requestOutcome` (an example save's receipt; a word save by the entry its request creates, or for a dictionary word by its list state), `notes.requestOutcome` (a note receipt by use case and request ID, without the original payload), `notes.lifeOutcome` (this computer's receipt of a trash request by its request ID), `words.detail` (word removals and example deletions, which have no request ID: still in the list, example still present) and `notes.details` (whether a note still exists). None writes, changes a use time or starts a cleanup. A record from another library is left unknown.
- **Mapping.** All writes took effect: `completed`; none did: `failed`; some did: `partially_completed`. A write the lookup cannot decide keeps the whole proposal `outcome_unknown` and its record. A missing note receipt counts as "never committed" only while the note still exists, because receipts are removed only with a note deleted forever; for a note deleted forever, or a new note whose ID is not known, it stays unknown. The updated receipt is stored and, like every saved receipt, sent with the next question.
- **Known limits.** A dictionary word saved and later removed from the list cannot be told apart from one never saved by this request, so it stays unknown. A word still in the list after a removal request, or an example still present after a deletion, is reported as `failed` even if the user reversed it by hand (these writes have no request ID to look up).

<a id="second-review-0133"></a>

## Second assistant review (0133)

The [assistant specification](../assistant-alignment.md) after its second review, implemented on 2026-11-20.

- **Errors (A9)** and **deadline (A12)**: see [Errors and costs](#9-errors-and-costs) and the technical key points.
- **Retry (A13)**: only the latest reply has Retry or Regenerate. The label follows the reply's state, not the kind of error.
- **Full conversation (A14)**: see "Long conversations" in the history storage plan.
- **Record confirmation (A11 with A14)**: a save returns `records`, the [position, proposal] of every dispatch record the stored copy holds. A card sends its writes only when its own proposal is among them, not merely when the save succeeded.
- **History (B1)**: retention defaults to keeping conversations. The list is ordered by last activity (`updated_at`, newest first). Over 1000 conversations, the one updated least recently is removed. Opening or listing never changes activity times.
- **Rejected registration (C2)**: the account row shows "OpenAI rejected this registration. Remove the saved account, then add it again." in error style. Sign in is disabled and the remove button is labelled "Remove saved account".
- **Sign-in outcome (C5)**: only `access_denied` is declined. Any other callback error is a failure whose technical details name the provider's error code (an OAuth code of letters, digits, `_`, `.` or `-`; anything else shows `callback`). A signed-in account that cannot send states one reason (`planBlock` in `i18n/ai-errors.ts`, shared by Settings and the composer's account menu): the last renewal could not be confirmed (`renewalUnconfirmed`, sign in again); renewal is paused by the service and resumes by itself (no sign-in button); the ChatGPT plan is not enabled (Enable ChatGPT plan); the session expired (sign in again).
- **Default connection (C6)**: new settings default to the ChatGPT account. When no mode was ever chosen, no ChatGPT account is signed in and the first API key is saved, mode `api` is saved with that provider (`store.saveKey`), so a later sign-in does not switch it back.
- **Task lists (D5)**: no list bullets. Each checkbox is disabled and named "Completed task" or "Open task".
- **Composer (D7)**: the "+" menu explains why search is off also when nothing is connected. The model menu opens during the first catalog read, with "Refreshing models…" and AI settings usable.
- **Floating window and docking (D9)**: see the UI layout above.
- **Returning to a conversation (D11)**: Back to chat or opening a saved conversation scrolls to the newest message.
- **Search incomplete (A5, E)**: "Web search did not complete." is shown in the reply, outside the fold.
- **Wording**: Japanese uses サインイン throughout (no ログイン). Chinese uses 推理强度 for reasoning effort.
