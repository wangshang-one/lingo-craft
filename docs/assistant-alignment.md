# Lingo Craft assistant specification

Updated 2026-11-20. This specification defines the behavior of the Lingo Craft assistant.

**Out of scope (settled in the [assistant design](architecture/ai-assistant.md)):** proposal and save-card kinds, attachment kinds, the auto-apply switch,
credential protection, the one-time disclosure notice, the OAuth
callback port and whether sign-in sends returning-account hints.

## A Conversation

- **A1 History.** Send includes the current conversation's earlier turns automatically. Above 24,000
  characters, whole oldest rounds are dropped; the newest user request always remains. History made
  only of ordinary text needs no preview; history carrying application data follows the application's
  disclosure review.
- **A2 Transcript.** The transcript shows every turn of the current conversation.
- **A3 Length.** A user message holds up to 12,000 characters. A reply holds up to 100,000 characters;
  beyond that the received text is kept and the reply is marked incomplete, not failed.
- **A4 Web search.** Connections that support search start with it on, including requests that carry
  application data. Search, application tools and data are offered in the same request. After an
  application read tool runs, later continuation rounds of that turn omit search.
- **A5 Budgets.** Each turn allows 12 application tool calls and 5 web searches. At a limit the tool is
  removed and the model is told to answer from what it has. When a batch reaches the limit midway,
  the remaining calls receive a limit result and one final round runs without tools. A paused Claude
  turn is continued at most twice, then "Web search did not complete." is shown in the reply, outside
  the fold.
- **A6 Stop.** Received text, sources and inline citations are kept and the reply shows "Stopped".
- **A7 While answering.** Account, provider and model menus and New chat are disabled. Switching the
  connection mode first warns that the current answer will stop.
- **A8 Finish reasons.** Normal completion is complete; the length limit is incomplete; safety reasons
  (Gemini SAFETY, RECITATION, BLOCKLIST, PROHIBITED_CONTENT, SPII and each provider's refusal marker)
  are refusals; any other reason is incomplete.
- **A9 Errors.** The provider's error body is read and mapped to one kind below. The UI shows the text
  and action of that kind, never an internal code, also for errors raised outside a reply (for example
  in a panel alert). Usage opens the ChatGPT plan usage page and applies only to the ChatGPT account;
  with an API key, quota opens AI settings and rate limit has no action. There is no automatic retry.

  | Kind                             | Text                                                                                                                        | Action      |
  | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------- |
  | Sign in again (401, refused key) | The sign-in expired or the key was refused. Sign in again or check the key.                                                 | AI settings |
  | Forbidden (403)                  | The service denied access for this account, key or model. Check AI settings.                                                | AI settings |
  | Quota                            | The usage quota has been reached. Review the plan or billing limits, or choose another connection.                          | Usage       |
  | Rate limit (429)                 | Too many requests. Wait a moment, then try again.                                                                           | Usage       |
  | Busy (5xx, 529)                  | The service is busy or temporarily unavailable. Try again later.                                                            | none        |
  | Web search unsupported           | Web search is not available for this connection or model. Turn off Web search and send again, or choose another connection. | AI settings |
  | Invalid request (400)            | The service did not accept this request. Try another model or a shorter message.                                            | AI settings |
  | Network                          | The service could not be reached. Check the network connection.                                                             | none        |
  | Timeout (A12)                    | The service timed out. Try again.                                                                                           | none        |
  | Unreadable reply                 | The service reply could not be read.                                                                                        | none        |

- **A10 Receipts.** Write proposals return a receipt status to the model: `awaiting_user_confirmation`,
  `completed`, `partially_completed`, `failed` or `outcome_unknown`. An identical proposal is submitted
  only once per turn.
- **A11 Reconciliation.** Writes are recorded durably before dispatch (prepared, dispatched, unknown).
  When a conversation reopens or the application restarts, the fixed request identity is looked up
  automatically with read-only calls (no button press), the receipt updated and the result given to
  the model on the next turn.
- **A12 Deadline.** A turn ends after 600 seconds with the Timeout kind. A request that receives no
  data is not failed before 120 seconds, so silent reasoning can continue.
- **A13 Retry.** Only the latest reply offers Retry or Regenerate: Regenerate when it completed, Retry
  when it failed, stopped or is incomplete. The new answer replaces that reply in the transcript.
- **A14 Full conversation.** When a conversation reaches the application's size limit, the oldest
  removable rounds are dropped, the newest rounds are kept and the transcript says "Earlier messages
  were omitted." The application keeps rounds that hold records it must retain (for example accepted
  writes or disclosed application data). When nothing can be removed, the transcript says "This
  conversation is full. Start a new chat." with a New chat action.

## B Storage

- **B1** Conversations stay on this computer, at most 1,000. The history list is ordered by last
  activity, newest first, and every stored conversation can be opened. When full, the conversation
  used least recently is evicted. Retention defaults to keeping conversations until the user chooses a
  period; the presets are outside this specification. The user can delete one conversation, or clear all after
  confirmation.

## C Sign-in and connections

- **C1 Renewal.** Renewal starts 5 minutes before expiry. When a renewal outcome is unknown and the
  application has restarted, the session stops being used and the user must sign in again.
- **C2 Rejected registration.** `invalid_client` during renewal is stored as a rejected registration.
  The account row shows, in error style, "OpenAI rejected this registration. Remove the saved account,
  then add it again." Sign in is disabled.
- **C3 Key format.** Save checks the prefix: OpenAI `sk-`, Anthropic `sk-ant-`, Gemini `AIza` or `AQ.`.
  A wrong format shows "The key format is not valid" and nothing is saved.
- **C4 Model catalog.** Read once when the assistant opens and again on Refresh models. Drop
  `chatgpt-*` and names containing `search`; keep at most 128.
- **C5 Sign-in outcome.** Cancelled, declined and failed are shown separately, failures with collapsible
  technical details. Only the provider's `access_denied` is declined; any other callback error is a
  failure whose details name the provider's error code. A signed-in account that cannot send states
  one of these reasons: the last renewal could not be confirmed (sign in again); renewal is paused by
  the service and resumes by itself (no sign-in offered); the ChatGPT plan is not enabled (Enable
  ChatGPT plan); the session expired (sign in again).
- **C6 Default connection.** New settings default to the ChatGPT account. When no mode has been chosen,
  no ChatGPT account is signed in and the first API key is saved, the mode becomes API keys with that
  provider and is saved, so it does not switch back later by itself. Test-only recipients never appear
  in the production UI.

## D Interface

- **D1 Reply order.** Body, result cards, one fold ("Sources · N" when sources exist, otherwise
  "Reply details"), then a footer action row.
- **D2 Actions.** Copy (labelled, "Copied" shown in place), Retry or Regenerate, Save file when the
  reply has a generated file.
- **D3 Sources and citations.** Each source is "[n] title" plus its domain. Inline citations are bordered
  `[n]` badges titled "Source n · title".
- **D4 Reply details.** Returned model, finish reason, usage (input and output tokens) and search count. The
  application may append further fields.
- **D5 Body style.** All headings bold; h1 text-lg, h2 and h3 text-base, h4 to h6 text-sm. Code blocks
  bordered, text-xs. Blockquotes use the muted foreground. Images render as an alt-text link. Task list
  items render as disabled checkboxes without list bullets, named "Completed task" or "Open task".
- **D6 Errors and stop.** See A9 and A6.
- **D7 Composer.** The Send tooltip names Enter to send and Shift+Enter for a new line. The plus menu
  explains when the connection has no web search, also when nothing is connected. The model menu is
  always visible with Refresh models ("Refreshing models…" while loading) and AI settings, both usable
  during the first catalog load. The Stop icon is 16 px.
- **D8 Header.** Button tooltips open below with a 4 px offset.
- **D9 Floating window.** Move and resize controls are keyboard operable. The window surface uses the
  page background token in both themes.
- **D11 Returning to a conversation.** Back to chat or opening a saved conversation shows the newest
  message.
- **D10 History list.** Shows date and message count, highlights the current conversation and deletes
  single conversations.

## E English labels

| Purpose             | Label                                        |
| ------------------- | -------------------------------------------- |
| History             | History                                      |
| New conversation    | New chat                                     |
| Float the panel     | Pop out                                      |
| Dock the panel      | Dock on the right                            |
| Close               | Close assistant                              |
| Add context         | Add to message                               |
| Return from history | Back to chat                                 |
| Generating          | Answering…                                   |
| Copy                | Copy / Copied                                |
| Retry               | Retry / Regenerate                           |
| Generated file      | Save file                                    |
| Sources             | Sources · N                                  |
| Details             | Reply details                                |
| Stopped             | Stopped                                      |
| Catalog             | Refresh models                               |
| Settings            | AI settings                                  |
| Connection mode     | ChatGPT account / API keys                   |
| Plan                | Enable ChatGPT plan                          |
| API provider        | Switch API provider                          |
| Account             | Sign in / Sign out / Cancel sign-in          |
| Remove account      | Remove saved account                         |
| Search incomplete   | Web search did not complete.                 |
| Omitted history     | Earlier messages were omitted.               |
| Full conversation   | This conversation is full. Start a new chat. |
