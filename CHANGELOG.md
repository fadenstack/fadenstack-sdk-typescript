# Changelog

All notable changes to the Fadenstack TypeScript SDK (every `@fadenstack/*` package). The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the packages follow [Semantic Versioning](https://semver.org/):
before 1.0, a minor version may break the API, and this file says where it does.

## [0.3.7] - 2026-12-29

### New

- **Steering** (`agents`, `ui`, `ui-web`, `ui-react`, `ui-vue`). A message written during a turn now waits. Enter sends
  it after the current step: the turn ends there, and the message goes next.
- The person can also send a waiting message when the answer is finished, or stop the turn and send it at once. A
  plain Stop puts waiting messages back into the composer, with the draft.
- A waiting message takes only what its `beforeSend` adds, through the new `OutgoingMessage.attach`. Chips added
  meanwhile stay for the next message. A message the host sends from `afterSend` goes before them.
- New API in `agents`: `ChatSession.requestYield()`, `yieldRequested`, `AgentResult.yielded`. In `ui`: `submit`,
  `steer`, `queue`, `stopAndSend`, `removePending`, `canSteer`, `pending`, `hasPending`, `PendingMessageViewModel` and
  `PendingKind`. Nothing is sent after `dispose()`.
- **Answered approval cards fold into their tool's line** (`ui`, `ui-web`, `ui-react`, `ui-vue`). The line shows the
  answer in the card's own words. Opened, it keeps what the card showed. Cards that still wait stay full.
- For hosts: a folded card stays in the turn's parts, marked `ApprovalPart.isFolded`. A custom `PartRenderer` must
  check it. `ToolCallPart` gains `approval`, `decision`, `whyAsked`, `target`, `declinedReasonText`, `sourceLine`,
  `dangerLabel` and `argumentsNote`, and ui-web `toolDangerBadge`.
- **Sources card** (`ui`, `ui-web`, `ui-react`, `ui-vue`). Sources with web addresses show as one card. Each row opens
  its page under the same rule as links in answers. Hosts: `Citation.address`, `Citation.chunk`, `CitationsPart.rows`,
  `hasSites`, `siteCount`, `SourceRow`.
- The skill `chat-sources` in `skills` teaches a model to cite so the answer and the Sources card agree.
  `addChatCardSkills()` adds it. A message asking for sources (English, German, French, Spanish) brings it into that
  turn.

### Fixed

- With Core 0.7.5, every turn ended as "tool denied", with a notice about client tools its rules took out. Now the
  notice shows once per session, and the turn completes. Those tools stay refused.

## [0.3.6] - 2026-12-29

### New

- Implicit chips (`ui-react`, `ui-vue`, `ui-web`) now have buttons after their text. "x" leaves the chip out of the
  next message, and "+" includes it again. Before, a click on the chip itself switched it.
- **Keep attached.** A person can now keep chips, to collect several items for one message. Set `pinnable: true` on an
  implicit chip. While it is included, a second "+" calls `chat.pinAttachment(chip)`. See
  [The chat panel](docs/chat-panel.md#context-chips).
- `AttachmentOptions.id` is the item's key. Keeping an item twice adds nothing, and the live chip is not sent beside its
  kept copy. `update(title, subtitle, id)` takes the new key. Also new: `chat.isPinned(chip)` and
  `AttachmentViewModel.fromContent(content, face)`.
- The `ui-web` styles give the chip buttons a 24 × 24 px click area (WCAG 2.2, 2.5.8). In the composer, many chips wrap
  to three rows, then scroll, so the text box keeps its height.

### Fixed

- A chip that is left out is no longer faded to 55 %. It now shows a dashed edge and a struck-through title. Its text
  keeps WCAG AA contrast.

## [0.3.5] - 2026-12-26

### New

- **Machine policy `acceptCertificates`.** The SDK reads the key, so one policy file serves every app. Default
  `allowed`, but `forbidden` where the policy names a `server`. An unknown value or an unreadable policy means
  `forbidden`.
- A rate limit's notice (429) now has the server's or the endpoint's own `code` and an `outcome`, in `NoticePart` and
  in the AG-UI notice.
- The composer's tool-mode and thinking buttons carry `data-mode` and `data-level` (React and Vue), so an app can
  style icon-only pickers.

### Fixed

- After Stop, the next request keeps the question and the text so far. The stopped turn's tool calls and results stay
  out. The chat export marks the answer "Stopped".
- Low, Medium and High thinking on vLLM, SGLang and llama.cpp now also send `reasoning_effort`, for models that read it,
  such as gpt-oss.
- The connection check and the chat panel now say when a 404 may mean a retired model.
- Stop everything now also ends an open Bypass question. Before, the question stayed open, but Bypass still needed the
  person's own Allow click.
- A refused copy or download, and the note after a copy without the AI mark, now stay until the person closes them
  or acts again.

## [0.3.4] - 2026-12-24

### Security fixes

- **Sending while a chat opens (affects `@fadenstack/ui` 0.2.0-rc.1 to 0.3.3).** A message sent while an earlier chat
  was opening could go out in that chat. The host's checks had run for the chat on screen. Now nothing is sent until
  the chat picked last is shown. Update; your app needs no change.
- **A sign-in's data on the device (affects `@fadenstack/agents` 0.2.0-rc.1 to 0.3.3).** The SDK now gives
  each server's data its own databases on the device. This fixes a security flaw. An advisory with details follows.
  Update now. See New.
- **"Remove my data" could remove another identity's data (affects `@fadenstack/agents` 0.3.0-rc.4 to 0.3.3).** The prefix
  `app:tenant:user` also matched `app:tenant:user2`. Now a key or database stays if another known identity matches it as
  well or better. Identities the device no longer knows are not protected. Use `hostKeyPrefix`, and list the old prefix
  while old keys exist.
- **Slow text handling on crafted input (affects `@fadenstack/provenance` and `@fadenstack/ui` from 0.3.0-rc.1, and
  `@fadenstack/agents`, `@fadenstack/client`, `@fadenstack/mcp` and `@fadenstack/skills` from 0.3.0-rc.4, to 0.3.3).**
  Some patterns took up to 6.2 seconds on 50 KB. This hit reading marked HTML and Markdown, removing tags and trimming
  text. They now run in one pass. Update.
- **Characters that hide text could reach the AI (affects `@fadenstack/agents` 0.2.0-rc.1 to 0.3.3).** The list for
  fenced content now covers variation selectors and other such characters. Attachment titles, kinds, sources,
  references and content, and an older tool result's preview, fenced or not, are now cleaned with it. A lone surrogate
  half is removed too. Update.
- **"Stop everything" missed waiting messages (affects `@fadenstack/ui` 0.3.0-rc.4 to 0.3.3).** A message still waiting for a slot
  (`turnGate`) or for its chat to start went out after the stop. Now "Stop everything" ends it as well, and nothing is
  sent. A slot the app gave is handed back once. Update.

### New

- Each server's data now has its own databases: `<base>:<tenant>:s.<server key>.<user>`, keyed by the client's
  `serverUrl`, not `apiUrl`. The new database `fadenstack-provenance-policy:<tenant>:<user>` keeps the last marking rule
  each server gave; "Remove my data" deletes it.
- Earlier databases stay in use when all their app records name this server. If they name only other servers, they are
  left untouched, and `earlierDataOtherAddress` is true. Otherwise they stay unopened, and `earlierDataSetAside` is true.
- `earlierDataShown()` records in `localStorage` that the notices were shown, for this origin. The SDK's chat panels call
  it; an app with its own panel calls it after drawing them. `acknowledgeEarlierDataSetAside()` acknowledges both.
- An earlier store that holds only the SDK's own log is removed unopened, with no notice. The new log gets event 2019
  `EarlierLogRemoved`, with a count only.
- `hostKeyPrefix(base, identity)` in `@fadenstack/agents` gives `<base>:<tenant>:<user>:`, both parts URL-encoded. No
  identity's prefix is the start of another's.
- `perIdentity` is now also called for the other identities on the device, with the new field `removing: false`. Their
  lists are only read.
- `AnswerCopy.mediaType`: a file that is not Markdown, such as a table as CSV, is saved as it is and signed by its
  hash.
- `FadenstackAgent.serverPrincipal`: the principal as the server named it, with the server's user id, not the
  `s.<key>.<id>` the SDK keeps. A host that keeps data per person can name that person as the server does.
- While a chat starts, the React and Vue panels now show "Starting" beside the disabled Send button, also to screen
  readers. A panel of your own can read `AgentChatViewModel.isStarting`.

### Fixed

- Answers the SDK reads whole are now limited to 32 MiB. A larger one throws `BodyTooLargeError`, a `FadenstackError`.
  MCP connections over HTTP are not covered.
- A time-stamp authority's answer over 1 MiB now counts as no answer. The record then keeps the labelled device clock.
- An app record's `server` address is now kept without a user name, password, query or fragment. The export copies
  the cleaned record, and an earlier record is read cleaned.
- With a server, content whose signed record cannot be made is now refused, whatever `on_missing` says. Up to 0.3.3,
  with `record`, the default, it was placed without its signed record or label.
- The refusal covers a tool's write (`ProvenanceRefusedError`, notice `provenance_refused`), a copy, a saved chat
  (`MarkedCopy.refused`) and a CSV file. Handle it in your app. `on_missing` still decides the watermark, a carrier and
  the label.
- Marking switched off on the person's server (503 `provenance_off`) lets content go without a signed record, with
  the notice `provenance_off` (`markingOff`). So does an own AI whose device cannot sign, with the notice
  `provenance_unsigned` (`unsigned`).
- When the server adds no AI marks, a copy, saved chat or CSV gets the result "unmarked" and the note
  `strings.unmarkedNote`.
- A machine policy's `server` that is not an http(s) address is still ignored. Now `standalone`, `mcp`, `skills`
  and `webSearch` are forbidden by default, as with a valid one. From 0.3.0-rc.4 to 0.3.3 they were allowed.

### Known limitations

- If the server's API address holds a user name or a query, sign out before Remove my data; the kept sign-in is not forgotten otherwise.
- For markup over 1,000,000 UTF-16 code units, the reader text is the markup itself. Its record has no text hash but
  is still signed and can be checked by its content hash.
- Browser stores used with two servers before 0.3.4 stay with the last server their record names.

Report a vulnerability to security@fadenstack.com, never in a public issue. Help:
<https://fadenstack.com/support/> (German: <https://fadenstack.com/de/support/>).

## [0.3.3] - 2026-12-18

0.3.3 fixes thinking levels on Ollama models without them, such as qwen3, and updates dependencies. Code
changed only in `@fadenstack/client` and `@fadenstack/agents`. No breaking change.

### Security fixes

These update the repository's dependencies, not the code of the published packages.

- **cross-spawn 7.1.2** (GHSA-ghv9-86vm-4v8m, GHSA-w3gc-668g-rf8f, GHSA-m6qr-m48x-3xhh). `@modelcontextprotocol/client`
  brings it for its `/stdio` entry. `@fadenstack/mcp` imports only the client's main entry and starts no programs.
  Your app's own lock file decides which cross-spawn it installs.
- **ws 8.23.2** (GHSA-37g9-w4hg-h9qr). Only jsdom brings it, for the SDK's own tests. No published package uses it.
- **vite 8.4.4** (GHSA-p4f5-76q4-ffq7: a development server reachable from the network could run code). vite serves
  only the tests and the web sample. No published package contains or requires it.

### New

- **Each package README names the publisher**, with a link to the Impressum.
- **The security policy says that the latest release gets security fixes** (`SECURITY.md`).
- **The check tries the thinking level `low`**, with one token. Its result, `EndpointReport.effortLevels`, is
  true when the server took it, false when Ollama refused it, and null otherwise. Also new and optional:
  `EndpointDialect.effortLevels` and `DirectChatClient.effortLevelsRefused`.

### Fixed

- **Low, Medium and High no longer make chats fail on Ollama models without thinking levels**, such as qwen3.
  They now send no `reasoning_effort`, and a standalone agent offers only Auto and Off.
- **When Ollama refuses a level the model lacks, the SDK sends the request once more without it**, and no level from
  that client after that. Other errors stay errors. Nothing is generated twice.
- **With thinking Off, qwen3:4b on Ollama no longer puts its reasoning into the answer.** The check marks it
  `thinksWhenOff`, and Off then sends no field. The Off item says "This model thinks even when Off."
- **The standalone page now says when two agent settings apply** (`docs/standalone.md`). The agent definition's
  `local_mcp_mode` and `local_skills_mode` apply only with a server. Without a server, `LocalProfileOptions` decides.
  Behaviour is unchanged.
- **As a hardening, a Brave search follows no redirect**, so the person's Brave key is not sent on to another address.
  A redirect ends the search with no results. No such redirect is known.
- **The SBOM follows no named standard.** The 0.3.0 notes should not have named one. It lists each package's own
  files, not the packages it depends on.
- **A fenced tool result now stays inside its fence when cut, previewed or read with `read_result`.** The SDK's cut
  note follows outside it.

### Known limitations

- The own-AI wizard's `wizardOwnNotice` (which names Fadenstack) and `wizardOwnBindingVersion` ("The German text is
  the binding version.") still speak for the maker of the app. An app made by someone else sets them with
  `withStrings`.
- **A machine policy's `server` that is not an http(s) address is ignored, with a warning** (`docs/machine-policy.md`).
  Then `standalone`, `mcp`, `skills` and `webSearch` are `allowed`, unless the policy sets them. Check
  `policy.warnings` after loading a policy.

Report a vulnerability to security@fadenstack.com, never in a public issue. Help: <https://fadenstack.com/support/>
(German: <https://fadenstack.com/de/support/>).

## [0.3.2] - 2026-12-07

0.3.1 with two fixes. No API, data field or default changes.

### Security fixes

None.

### New

None.

### Fixed

- **Content whose marks could not be made is refused under `on_missing: refuse`** (`@fadenstack/provenance`). Under
  `on_missing: refuse`, content is now refused (`written: false`, "not placed: refused") when every marker of a needed
  layer fails to prepare, instead of being placed unmarked. Your insert is not called. `place()` throws a
  `ProvenanceRefusedError` ("Not written: this agent only places content it can mark as AI-generated, and here it could
  not be marked."), the transcript gets a `provenance.refused` entry and the user a `provenance_refused` notice, as for
  every refusal. The record is signed by then, so the placement is reported to the server as not written (`written:
  false`, `failure` `ProvenanceRefusedError`) with every layer `applied: false`, as a failed insert is. A layer counts
  only when all its markers threw in `prepare`; a metadata marker with `carrier: false` does not count. With the
  default `record` nothing changes: the content is placed and the layer is reported missing. The .NET SDK 0.3.2 and the
  Python SDK do the same. [Provenance](docs/provenance.md#what-place-does)
- **The own-AI wizard no longer states a limit of liability** (`@fadenstack/ui`, so the React, Vue and web panels).
  `wizardOwnLiability` limited the liability of whoever ships the app, which only that app's own terms can say. It
  now reads "Liability follows this app's terms and the applicable law." in English, German, French, Spanish and
  Chinese (Simplified). An app that sets the string with `withStrings` keeps its own text.

### Known limitations

- The own-AI wizard's notice (`wizardOwnNotice`, which names Fadenstack) and its line `wizardOwnBindingVersion` ("The
  German text is the binding version.") still speak for the maker of the app. An app made by someone else sets them
  with `withStrings`.

Report a vulnerability to security@fadenstack.com, never in a public issue. Help: <https://fadenstack.com/support/>
(German: <https://fadenstack.com/de/support/>).

## [0.3.1] - 2026-11-30

### Data fields

Fields added or changed since 0.3.0; no field is removed. A row marked Yes goes to the organisation's server, changes a default, or records what a person did, and a works agreement may need an update.

| Change | Field | Where | Mode | Purpose | Default and who can switch it | Retention | Works agreement? |
|---|---|---|---|---|---|---|---|
| Added | App record `server`: the address the agent's sign-in is kept under (`apiUrl`, else `serverUrl`); none for the own AI | IndexedDB `fadenstack-apps:<tenant>:<user>` | G | Name the identity by its server in another identity's "Remove my data", and let the app forget that identity's kept sign-in | On, written at each start on a server; no switch | Until the app's or the person's data is removed | No |
| Added | App record `displayNames`: the app's name per language (`en`, `de`, `fr`, `es`, `zh-Hans`) | IndexedDB `fadenstack-apps:<tenant>:<user>` | G, S | Name this app in another app's "Your data" in the viewer's language | Set by the app (`describeApp({ displayNames })`); the person cannot switch it | Until the app's or the person's data is removed | No |
| Changed | "Remove my data" also reaches this browser profile's other identities (their databases `<base>:<tenant>:<user>` and `localStorage` keys), each only when the person ticks it | The person's stores in this browser | G, S | Let the person remove all their data in the browser, not only the identity in use | None ticked; the person ticks | Another identity's removal can now end it too | No |
| Added | Browser log: each entry's `LogEvent` and time (never a prompt, an answer, an argument or a result) | IndexedDB `fadenstack-log:<tenant>:<user>`; before anybody signed in, `fadenstack-log` | G, S | The SDK's own log, for "Copy details" in "Report a problem" | Off until the app turns it on (`useBrowserLog`); the app sets its limits | 500 entries and 7 days by default, the oldest dropped first; in the person's export and removal | No |
| Added | Hook contexts: `argumentsSha256` in the tool-call context; `approvalRequested` (session and call ids, tool, source, class, `askedByHook`, `argumentsSha256`) and `approvalDecided` (outcome, scope) on `AgentHooks` | The app's own hooks | G, S | Let a hook tie a call to its card and to the record of tool calls | On for an app that registers hooks; the person cannot switch it | The SDK keeps nothing | No while the app keeps nothing; an app that stores the outcome keeps what a person approved or declined, a Yes row of its own |
| Added | Machine policy key `supportEmail` | The machine policy the app hands the SDK (`MachinePolicy.supportEmail`) | G, S | Whom "Report a problem" writes to | Not set; IT by policy (standalone without it: the chat's `supportEmail`, then `support@fadenstack.com`) | Until IT changes it | No |
| Added | "Report a problem" mail: the app and its version, the SDK's version, the system, the mode, the agent (name, version, model), the server (governed) or the endpoint's kind (standalone, never its address), the time, an error's code and request id; no chat content, no person or user id | Handed to the person's mail program (`mailto:`, through `openLink`) only when they press "Write mail"; "Copy details" copies the same text and the browser log's last 50 entries (never in the mail) | G, S | Let the person report a failure with what support needs | Nothing leaves unless the person sends the mail; IT sets the address | Per the receiving mailbox | No: the person sends it or not |
| Changed | Client log events `Request` and `RequestFailed`, field `Route`: a template (`/v1/sessions/{id}/messages`); before, the path with its ids | SDK log | G, S | No ids in the log, as the .NET SDK | On; the app's logging settings | Per the app's log | No |
| Changed | "Remove my data" also takes what the host names per identity (`useHostData({ perIdentity })`: IndexedDB databases and `localStorage` prefixes), for the identity in use and each ticked one; names in the SDK's own namespaces are left alone | The host's stores in this browser | G, S | Remove what the host keeps per person (the Nextcloud app's panel preferences per Nextcloud user) when they ask (GDPR Art. 17) | On for a host that names them; the person chooses the removal | They go with the person's data, which changes the retention of what they hold | Yes: the retention of a Yes field changes, wherever a host names stores that hold one |
| Changed | What goes to the model: a tool result longer than a quarter of the history budget goes cut, with a footer; past the budget the oldest turns go in a batch and a note at the end of the person's newest message says so (compaction, when the model's window is known) | G: the request to the gateway; S: the request to the person's endpoint | G, S | Keep each request inside the model's window | On when the window is known; no switch | The transcript keeps everything as before; requests carry less | Yes: what reaches the server changes (it holds less, and the note carries no personal data) |
| Changed | An endpoint's error message no longer carries the endpoint's own words (they can echo what was sent); they are in `endpointMessage`, which the SDK never logs or shows | Errors, and so a host's logs | S | Keep what was sent out of logs and screens (ASVS 5.0 V16) | On; no switch | Less goes into a host's logs | No |
| Added | `read_result` calls in the record of tool calls and, governed, in the tool events: the tool's name and the hash of its arguments (never the text of `find`) | The person's record of tool calls on the device; G: the gateway's tool events | G, S | Let the model read an earlier result back instead of answering from memory | On when the model's window is known; no switch | As the record of tool calls | Yes: the record of tool calls it joins |
| Added | Agent log events 2095 (a request rebuilt after the model refused it as too long: turn id and round) and 2096 (instructions and tools over 30% of the window: token counts) | SDK log | G, S | Say what the history budget did | On; the app's logging settings | Per the app's log | No |
| Added | Agent log events 2097 (a chat stage took read_result out), 2098 (a round asked again after it stopped with nothing: turn id and round), 2031 (a round asked again after it wrote a tool's arguments as text: turn id and round) and 2099 (a round that ended without an answer: turn id, round, finish reason, token counts, whether it was asked again) | SDK log | G, S | Say why an answer was missing | On; the app's logger | Per the app's log | No |
| Changed | What goes to the model: when a round after tool results stops with nothing written, it is sent once more with the app's note "write your answer to the person now, from the results above" (one request only; the transcript keeps no trace of it) | G: the request to the gateway; S: the request to the person's endpoint | G, S | An answer instead of "No answer came back" | On; no switch | Not kept | Yes: one more request reaches the server, the note carries no personal data |
| Changed | What goes to the model: when a reply is a tool's arguments written as text, the round is sent once more with that reply and the app's note "your last reply was the arguments for `<tool>` written as text, not a call" (one request only; the reply is not kept as the answer) | G: the request to the gateway; S: the request to the person's endpoint | G, S | An answer or a real call instead of arguments shown as the answer | On; no switch | Not kept | Yes: one more request reaches the server; the note names a tool, no personal data |
| Added | Profile field `builtin_skills.mode` (`allow` or `disable`; absent counts as `allow`), read from the server | The agent's profile | G | Let the organisation turn the app's own skills off | `allow`; the server (core has no admin switch yet), IT by machine policy, the person per skill | Not kept | Yes: it switches what of the app's own skill texts reaches the server; no personal data |
| Added | Machine policy key `builtinSkills` | The managed policy (`chrome.storage.managed`, the app's policy file) | G, S | Let an organisation hold the app's own skills off | Allowed; IT by policy; fails closed | Until IT changes it | Yes: it switches what of the app's own skill texts reaches the server; no personal data |
| Changed | What goes to the model: with local skills off and built-in skills on, a message that matches one of the app's own skills (or names it with `$slug`) brings that skill's text into the request; before, nothing of the app's skills went with local skills off | G: the request to the gateway; S: the request to the person's endpoint | G, S | Let the app's own skills work where personal skills are off | On; the server's `builtin_skills`, IT's `builtinSkills`, the person's switch per skill | Not kept | Yes: more of the app's own text reaches the server; no personal data |
| Changed | What goes to the model: when the round limit stops a turn, one more request without tools (tool mode `off`) and with the app's note asking for a short account of what was done, what failed and what is left | G: the request to the gateway; S: the request to the person's endpoint | G, S | An answer instead of silence at the round limit | On; no switch | The account is kept in the transcript as the turn's answer; the note is not kept | Yes: one more request reaches the server; the note carries no personal data |
| Changed | A failed call's result gets a fixed line when the same tool failed with the same arguments in two or more rounds of the turn ("this call has now failed 2 times with the same arguments ...") | The transcript on the device; G: the request to the gateway; S: the request to the person's endpoint | G, S | Stop the model from repeating a failing call | On; no switch | As the transcript | Yes: a fixed line more reaches the server; no personal data |
| Added | Log events 2032 (a turn reached its round limit and the model is asked for an account: turn id, rounds) and 2033 (a call failed again with the same arguments: turn id, tool name, count) | SDK log | G, S | Say why a turn made one more request, and which tool kept failing | On; the app's logging settings | Per the app's log | No |

### Added

- **Built-in skills have a switch of their own** (`@fadenstack/client`, `@fadenstack/agents`, `@fadenstack/skills`, `@fadenstack/testing`). The app's bundled skills (`SkillsOptions.bundled`) no longer follow `local_skills`: they are on unless the profile's new `builtin_skills.mode` is `disable` (absent counts as `allow`, an unknown value as `disable`; `AgentProfile.builtinSkills`) or the machine policy's new key `builtinSkills` forbids them (`MachinePolicy.builtinSkills`; an unreadable policy forbids them; the agent then sets the profile's mode to `disable`). The person's switch per skill counts as before. The skills module runs when built-in or local skills are on and offers only what is: bundled skills when built-in skills are on, the person's own only when local skills are. With built-in skills alone the model gets no `load_skill` or `read_skill_resource` and no list: a message that matches a bundled skill, or a `$slug` the person names, puts the skill's text into the turn, with a header that names no tool. A gateway that holds the skill tools back while `local_skills` is off therefore needs no change. The module acts the same where local skills are allowed but it finds none of the person's skills, and offers the tools again once one is there. `"builtin_skills": null` and `"mode": null` read as absent, that is allow. A bundled skill without `fadenYaml` comes only by `$slug` then, and its resources are not reachable. While built-in skills are off, a bundled skill's name stays the app's. `FakeGateway`'s agents take `builtinSkills`. [Skills](docs/skills.md#where-skills-come-from-and-who-decides), [Machine policy](docs/machine-policy.md#keys). The .NET SDK's `BuiltinSkills`.
- **"Remove my data" also offers this browser profile's other identities** (`@fadenstack/agents`, `@fadenstack/client`, `@fadenstack/ui`, `@fadenstack/ui-react`, `@fadenstack/ui-vue`). A browser profile may hold the person's own AI and one or more server accounts, each in databases of its own (`<base>:<tenant>:<user>`), and a removal took only the identity in use, so the own AI's chats stayed after a removal while signed in to a server. Both confirmations ("Remove my data…" and "Remove all…") now list the other identities with data of this app (all apps for "Remove all"): "Your own AI", a server by its address, or "An earlier server connection" when no address was recorded (data from before 0.3.1), each with its chats and when it was last used (the date in the person's regional format: `MyDataSettingsOptions.locale`, the browser's by default, as the chat's `locale`; the record of tool calls' "since" date too); never a user name or id. **None is ticked**: the device cannot tell whether another identity is the same person, and nothing of it goes without its tick. The confirmation says what stays ("Stays in this browser: …"; the texts say "in this browser", as the panel does), and the result how many other connections went. API: `FadenstackAgent.myDataIdentities(scope)`, `deleteMyData({ scope, alsoFor })` (each identity must be one a fresh listing still holds, or nothing is removed: a `TypeError`), `MyDataIdentity` (holds no tenant or user id), `DataDeletion.otherIdentitiesRemoved`; the app record now keeps the server's address (`fadenstack-apps`, `server`). A host that keeps something per identity (a sign-in per server) learns which identities went through the third argument of `HostData.remove` (`HostDataRemoval.otherIdentities`; a callback written for two arguments works as before) and forgets their kept sign-ins with `forgetSignIn(store, server, agent)` for each `MyDataIdentity.agents` (this app's agents its records name, so a sign-in without a chat goes too; the device's copy only; the server ends a sign-in when it expires). A kept sign-in is keyed by server and agent, not by person: an identity on the server in use is marked `sharesSignInWithCurrent`, and a host skips its sign-ins, or it would sign the person out of the identity in use. The app record keeps the address sign-ins are kept under (`apiUrl`, else `serverUrl`). `MyDataSettingsViewModel.otherIdentities`, `setIdentityChecked`, `staysText`; `MyDataSource.identities` and `delete`. React and Vue show the list; five languages. `DataDeletion.otherIdentitiesRemoved` is optional (absent counts as none), so code that builds one by hand needs no change.
- **Copy on a test's line in Tools** (`ToolsPageOptions.clipboard`; `@fadenstack/ui`, `@fadenstack/ui-react`, `@fadenstack/ui-vue`): the line a test leaves on the add or edit sheet and in a server's details ("Not started: an argument holds a character that Windows would run as a command …") has an icon-only Copy button at its end, named and with the title "Copy" in the five languages, and "Copied" below it for a few seconds (a polite status). The button shows only when the app gives the page its clipboard; without one there is none. The line is copied as it is (the TypeScript packages have no profile-folder masking, unlike the .NET SDK). `ServerSheetViewModel` and `ServerDetailsViewModel` have `canCopyTest`, `copyTest()` and `copyStatus`.
- **The approval card in the hooks** (`@fadenstack/agents`): two optional points on `AgentHooks`, so a hook knows which call a card is for. `approvalRequested(context, signal)` runs just before the person is asked about a call the hooks saw, `approvalDecided(result, signal)` once it is decided, before the tool runs. Both carry the `sessionId` and the `callId` the hook saw in `beforeToolCall` (`ToolApprovalHookContext`: the call's ids, tool, source, class, `askedByHook` and `argumentsSha256`, the hash of the arguments as the card and the record of tool calls have it, which `ToolCallHookContext` now carries too; no arguments, no target, no reason), and the result its `outcome` (`allowed`, `denied`, `timed_out`, `cancelled`) and the `scope` of an allowed call (`ToolApprovalHookResult`, `ApprovalOutcome`). A call that asks goes: `beforeToolCall`, the tool's `describe`, `approvalRequested`, the approval handler, `approvalDecided`, the tool (only when allowed), `afterToolCall`; every `approvalRequested` gets exactly one `approvalDecided` (`cancelled` when the turn stops or the handler fails), and a hook hears how a card ended only if the card reached it. A call that runs unasked, or that a standing approval or a grant answers, gets neither. They only watch: one that throws or rejects is logged (2060) and changes nothing. A hook without them works as before. Before this, a tool's `describe`, which gets the arguments alone, was the only sign that a card was shown, and two chats making the identical call could not be told apart. The .NET SDK's `IAgentApprovalHooks`. [Hooks](docs/interop.md#the-approval-card).
- `describeApp({ name, displayNames })` (`@fadenstack/agents`): an optional name per language (`en`, `de`, `fr`, `es`, `zh-Hans`) that the panel's texts use instead of `name` (the German panel can say "Chrome-Erweiterung"). It is kept in the app's record in `fadenstack-apps` (`AppRecord.displayNames`, `MyDataApp.displayNames`, `AppRecords.record(app, agent, now, displayNames?)`), so another app that lists the apps shows it in its language; a language without one falls back to `name`. New: `AppDisplayNames`, `AppLanguage`, `appDisplayName()`, `cleanDisplayNames()`, `FadenstackAgent.appDisplayNames`.
- "Report a problem" (`@fadenstack/ui`, `@fadenstack/ui-react`, `@fadenstack/ui-vue`): a sheet over the chat panel that says to whom a report goes and shows what the mail will contain, opened from a button beside "Copy details" in About and from a link on a failed turn's error (which adds the error's code). The SDK sends nothing: "Write mail" hands a `mailto:` link to `openLink`, "Copy details" copies the text (with the browser log's last 50 entries, never in the mail). The address is the machine policy's `supportEmail`; in standalone mode then the chat option `supportEmail`, then `support@fadenstack.com`; in governed mode only the policy's key, without it no mail and the organisation's Help link. An address must be one plain address, which keeps a policy or an option from adding a recipient, a bcc or a body. The pure builder `buildReport`, `isSupportEmail`, `describeSystem` and `errorForReport` are exported; the .NET SDK builds byte-identical mails from the same table of cases. New texts in all five languages. No data leaves the device because of it.
- The machine policy key `supportEmail` (`@fadenstack/agents`): `MachinePolicy.supportEmail`, `isSupportEmail`, `DEFAULT_SUPPORT_EMAIL`; a value that is not one plain address is reported in `warnings` (never the value) and counts as absent. `FadenstackAgent.browserLog` and `endpointDialectName` give the sheet the log and the endpoint's kind.
- A small log in the browser (`@fadenstack/agents`): `AgentBuilder.useBrowserLog({ maxEntries, maxAgeDays, minLevel })` keeps the SDK's own log entries in the signed-in person's IndexedDB database `fadenstack-log:<tenant>:<user>`, at most 500 entries and 7 days by default, the oldest dropped first, written in batches without blocking the agent, and counted in `dropped` when the database fails (.NET: `FadenstackFileLoggerProvider`). It holds the `LogEvent` and its time and nothing else, never a prompt, an answer, an argument or a result; it is the agent's and the client's logger beside one set with `useLogging`. The class `BrowserLog` (`entries()`, `clear()`, `flush()`, `dropped`) is exported for a host that builds its own; in Node the entries stay in memory. "Export my data" lists it (`databases.log`), "Remove my data" deletes it, and "Remove all my Fadenstack data" also deletes the log kept before anybody signed in.

- **A host's own data per identity goes with "Remove my data"** (`useHostData({ perIdentity })`). The SDK asks `perIdentity({ tenantId, userId, isOwnAi, inUse })` inside the removal, for the identity in use and each other identity the person ticked, whatever the scope, and deletes the IndexedDB databases and `localStorage` keys it names. The identity's ids reach only that function, never a panel. Names in the SDK's own namespaces (`fadenstack-…`, `fadenstack.…`, or a start of them) and empty prefixes are left alone; a function that throws for one identity stops nothing else. .NET: `AgentBuilder.UsePersonFolders`.
- **Compaction part A: the history budget follows the model's window** (as .NET). With a known window (`AgentProfile.contextLength`: core 0.7.2's `context_length` in the profile, or the endpoint check's in standalone mode), a request's history gets one budget, H = min(today's 24,000, (window − reply reserve) × 0.9 − tool definitions) − instructions, so it can only be smaller than before. Each tool result is cut to a quarter of H, with a footer that names its tool and how to read on; past H the oldest whole turns go in one batch to 60% of H, and a note at the end of the person's newest message tells the model so, not to guess and not to say that something was never given ("Note from the app, not from the person"; the transcript keeps the message as written; a text part of its own beside a picture). It sits there, not in a system line, because a gateway merges every system message into the first for a model whose template takes only one (core's `_system_first`, Qwen 3.5 and later), and a 14B model passed over it at the start (seen in the Nextcloud app); while a drop holds, the previous turn is read again on each new turn. The cut is found by replaying the history from the first turn, so every build lands on the same one; the newest turn always stays. When the model refuses a request as too long before it said anything (`EndpointContextLengthError`, or `context_length_exceeded` from a server or a stream), the history is built again once at 75% and the session keeps that share; a second refusal ends the turn as before. The `context_trimmed` event (counts only, said when they change, never sent to a server) lets an app tell the person; log events 2095 and 2096. Without a known window, today's rule stays. New: `ContextBudget`, `ContextBuild`, `ContextBuilder.buildWithin`, `ErrorCodes.contextLengthExceeded`; the testing package's `FakeAgent.contextLength`.
- **`failureText(strings, error)`** and **`hostErrorText(strings, error)`**: what a person is told about a failure, in the panel's language, as .NET's `UiStrings.FailureText` (one sentence per kind the SDK knows, the status alone for another error of the person's own AI, a Fadenstack server's refusal in the server's own words, a generic sentence for anything else; the error's message is never shown, OWASP ASVS 5.0 V16.5.1). The chat uses both; a host hook keeps its own sentence.
- **`ToolInvocation.argumentsSha256`**: the hash of the call's arguments the hooks, the card and the record of tool calls get, taken before a stage changes the arguments.
- **Core 0.7.2's pictures with personal-data checks on**: `faden.pii_pictures_unchecked` becomes one line under the answer in the panel's language (`picturesUncheckedRenderer`, `picturesUnchecked(strings, count, name?)`), never the gateway's English, and is passed on to AG-UI clients; the refusal `pii_pictures_refused` is the picture refusal `notChecked` (`ErrorCodes.piiPicturesRefused`) with its own sentence. Five languages.
- **The wizard's own-AI terms say what goes to the time-stamp service** when the app names its authority (`WizardOptions.timestampAuthority`, the one it gave `LocalProvenanceOptions`): DigiCert's, or another one by its host only. No line without one (the Nextcloud app contacts no time-stamp service). React and Vue; five languages, German binding.
- **A failed MCP server's reason in the panel's language** (`McpServerStatus.failure`, `LocalServerInfo.failure`, `failedServerReason`): no answer in time, sign-in refused, address not reachable, stopped, other; `detail` keeps the module's English for "Copy details".
- **Compaction part B: earlier results as a preview with their id, and `read_result`**. With the model's window known, the agent offers the SDK's `read_result` tool (a reserved name; core 0.7.2 takes it as the SDK's own read tool). Once a turn has ended, each of its results longer than 8,000 characters goes in later requests as an 800-character preview with its id, except the three newest results, which stay whole (Anthropic's context editing, Deep Agents' preview); the previews are fixed at the turn's end, so the prompt's start stays the same. The cut footer and the note for dropped turns point to `read_result`, and say to use `find` for a page, a heading or a term rather than a guessed offset; when the result marks its parts with one word ("[Page 1]", "[Page 2]"), they name the marks; `find` with a part's mark, such as "[Page 10]" (also "page 10" without the brackets, in any case), gets that part whole, and an offset read says which marks its slice spans. It reads an earlier result of this conversation by its call's id, with an offset and a length (6,000 by default, 16,000 at most) or `find` (up to three passages); without an id, `find` searches the whole conversation, the dropped turns included. It reads only the transcript of the session the call belongs to, and only what the history itself may carry: never another conversation, a host command's result or a refused turn (OWASP ASVS 5.0 V8). `context_trimmed`'s `resultsStubbed` counts the previews. For a JSON result, the preview shows the first characters of its longest text, by its field's name ("It is JSON; its "text" text begins: ..."), not the wrapper (in the Nextcloud app, a file's preview showed only its id, name and grant). Previews and the read-back texts start only once a request of the session carried `read_result` past every chat stage to the transport (in the Nextcloud app, with the tool taken out by an app's stage, a 14B model answered one file's question from another's preview); until then, and after a stage takes it out, the history is part A's, with results whole or cut.
- **About names who makes Fadenstack and links its Impressum.** `aboutView` has `publisher`, "Fadenstack is a product of Emagin8 UG (haftungsbeschränkt)" (`FADENSTACK_PUBLISHER`), whatever app or agent the panel shows, and its `links` end with *Impressum*, the legal notice on fadenstack.com (`FADENSTACK_IMPRESSUM`; `ref` and `v` like the other links), two steps from the panel (DDG § 5). Five languages (`aboutPublisher`, `impressum`); the link takes the website footer's word (Impressum, Mentions légales, Aviso legal, 法律声明). `text` (*Copy details*) is as it was. The React and Vue panels show both; a host that draws About itself shows `publisher`. The .NET SDK's `AboutInfo.PublisherText`.
- **The AI notice is `role="note"`** in the React and Vue panels (AI Act Art. 50(5)); it stays the message field's description (`aria-describedby`). The .NET SDK's `NoticeText`.
### Changed

- **An honest end at the round limit** (`@fadenstack/agents`). When `useMaxRounds` stops a turn, the model is asked once more, without tools and in the `off` mode, for a short account of what it did, what worked, what failed and what is left (`[Note from the app, not from the person: ...]`, sent with that request only); a call it makes then is never run, and an empty account adds no notice of its own. The turn ends with the account as its text and the `round_limit` notice; its outcome is unchanged. Log event 2032. [Outcomes](docs/outcomes.md). The .NET SDK also reports a delegated task that ended so as failed, with a tally its host counts.
- **A guard against the same failing call** (`@fadenstack/agents`). From the second round in which the same tool failed with the same arguments, the call's result ends with "[Note from the app: this call has now failed 2 times with the same arguments. Change the arguments or the approach; do not send it again unchanged.]". Other arguments count apart, the same call twice in one round counts once, and the count starts again with each turn. Log event 2033.
- **A refusal by the organisation's rule says "Not sent", not "Something went wrong"**. A message the organisation's rule refuses (a 403 `pii_pictures_refused` today) shows the turn as "Not sent" with the server's reason, without "Report a problem" and without "Try again": it is no fault, and the same message would be refused again. A real failure keeps "Something went wrong". `TurnViewModel.isRefused` and `errorTitle`. No new words: the existing "Not sent".
- **Picture support is read again when a picture meets "does not see pictures"** (a panel started during a gateway restart kept the message for the whole chat). The panel now asks the agent's profile as it is, not as it was when the panel started, and a refused picture makes the agent read its profile again at once (at most every 30 seconds); when the model now sees pictures, the message goes and the picture can be added.
- **A tool call written as text is no answer** (gpt-oss in Ollama wrote find_files' arguments as its reply, and the person saw them as the answer). A reply whose whole text is one JSON object that fits one offered tool's parameters (all its required ones, no others), or a call's envelope (`{"name": "<tool>", "arguments": {...}}`), is held back while it streams and not kept as the answer; the round is asked once more with that reply and the note "[Note from the app, not from the person: your last reply was the arguments for `<tool>` written as text, not a call. To use the tool, call it; to answer, write your answer for the person.]" ("a tool" when two tools fit). A second time gives the `empty_answer` notice with category `text_call`. A reply that begins with `{` and is no such call is shown whole when it ends. The SDK never runs such text as a call. Agent log event 2031. (`textCall`)
- **The approval card of a tool that reaches outside says what goes out and what comes in**. The old sentence, "What it is given leaves your organisation: it goes to another site.", was wrong for a read such as the browser lane's, which sends nothing new. Following the tool's class would make it wrong for a web search instead, whose query does leave. So one sentence for every open-world tool: "It works with another site: what it sends there leaves your organisation, and what comes back enters this chat." (German: "Es arbeitet mit einer anderen Website: Was es dorthin sendet, verlässt Ihre Organisation, und was zurückkommt, gelangt in diesen Chat."), in all five languages. The badge stays "Goes outside".
- **A round that stops with nothing after tool results is asked once more** (gpt-oss in Ollama stopped after a tool result though it had room; as .NET). Only after tool results, only when the round ended with a normal stop and nothing of an answer came (no text, no tool call, no refusal), the same request goes once more with a user-role note at its end: "[Note from the app, not from the person: write your answer to the person now, from the results above.]" (Cline's and Roo's nudge; `NUDGE_NOTE`). If that comes back empty too, the person sees the notice as before. A round that used up its length, a refusal and the turn's first round are not asked again. Agent log event 2098 says so; 2099 gives an empty round's finish reason and token counts (counts only).
- **A model that reasons anyway gets the reasoning reserve.** The answer's reserve in the history budget is 8,192 tokens, not 4,096, also when the endpoint check found that the model reasons even when told not to (`AgentProfile.thinksWhenOff`, from the check's `thinksWhenOff` in standalone mode; gpt-oss, for one), not only when the person set a reasoning effort. It only makes the history budget smaller.
- **The Tools page's bar in one row** (React and Vue). The search box, then the places as icon-only toggles with their counts (title and accessible name carry the words: "In this app · 12"), then the policy as a shield with its title. The Add button at the top is gone: the dashed add area (Add a server, Import) is the home view, at the end of the list when there are servers. While a place or a search narrows the list, a back arrow ("Show all", five languages) returns to the home view. `ToolsPageViewModel.isFiltered`, `showAll()`, `showsAddArea`, `togglePlace` and `isPicked` are new; `showsAddButton` is gone (a host that used it uses `showsAddArea`). The .NET skins the same.
- **A calmer chat header, as popular chat apps have it** (React and Vue). The tool mode's selector moves from the header to the composer's bottom row, after the host's own buttons; the thinking selector to just left of Send. The header keeps the avatar, the title, a new slot right after the title for the host's small mark (`titleExtra` / `title-extra`), the history, a new chat, the host's controls (`headerExtra` / `header-extra`) and the settings. In a narrow panel the title gives way first, then the mode's label, then the thinking's; both menus open above their buttons. The .NET skins the same (`ChatView.TitleBadge`).
- **The connection wizard's first page is centred**: the title, the line and the choices as a column up to 420 px wide (`fdn-wizard-welcome`); the form pages and longer texts stay left-aligned. The .NET skins the same.
- **Behaviour change: a hook's `toolHook.ask` now always asks** (`@fadenstack/agents`). It makes the call a rule of its own in every tool mode: the person is asked about this very call, the card carries the hook's reason and offers allow once and deny only (`ApprovalRequest.requiredByRule` is set; `canAllowForSession`, `canAllowAlways` and `grantDurations` are not offered), and nothing standing answers it: no earlier "allow for this chat", no "always", no grant for a time, a stretch of work or Bypass. Without an approval handler (headless) the call is declined. Before, the ask counted only where the policy would have run the call unasked; where the policy itself asked (ask mode, a destructive or unclassified call, an open-world call below auto, a contract's `approval: ask`), it was "asked as before", so a standing approval or a grant could let the call run without a card, and the card showed the SDK's reason. **Who is affected:** apps with a hook that returns `ask` for calls the policy already asks about. Their people now see a card for each such call, also inside a grant and after "for this chat", and a headless host has such calls declined where a standing approval or a grant used to run them. The transcript's `approval.decision` entry of such a call says `rule: true` and scope `once`. A hook's `deny`, a hook that goes on, and the floor (`ApprovalFloor`) are unchanged; nothing changes on the wire. The .NET SDK changes the same way. OWASP ASVS 5.0 V8.
- The text of the content-logging setting (`contentLoggingIntro`, in English, German, French, Spanish and Simplified Chinese) now says that prompts and answers written while it was on stay in the app's logs until the app deletes them, and that "Remove my data" removes them where the app keeps its logs with the SDK. `docs/interop.md#content-logging` tells hosts to keep such content no longer than their logs' retention and to delete it with "Remove my data".
- The wizard's removal text (`wizardRemoveBody`) and the web-search key line (`webSearchKeptStore`) no longer name "this computer's key store" either: "Its key is deleted from this device." and "The key is kept encrypted on this device and is never shown again." (all five languages).
- The connection wizard's key help (`wizardKeyHelp`, in English, German, French, Spanish and Simplified Chinese) no longer says the key is in "this computer's key store, never in a file", which is not true of every host (a browser keeps a non-extractable WebCrypto key in the profile's IndexedDB; the desktop an encrypted file). It now says: "The key is kept encrypted on this device, never in the settings or a log." A host's own key store must meet that sentence, or the host replaces the text (`docs/connecting.md`).
- The app's name in the panel's texts (`myDataConfirmThisAppTitle`, `myDataConfirmThisApp`, `myDataRemoved`, About's `aboutApp`, and the list of other apps that share the data) is now quoted after a noun, so that any name reads correctly in all five languages: `Remove your data from the app "Chrome extension"?`, `Ihre Daten aus der App „Chrome extension“ entfernen?`, `Runs in the app "Word add-in"`, with each language's quotation marks; About quotes the name only and puts the version after it (`aboutApp(app, version?)`: `Runs in the app "Chrome extension" 1.3.0`) (`UiStrings.appQuoted` quotes a name in a list). `name` itself is unchanged in the manifest, the records and the record of tool calls.

- **Behaviour change: an endpoint's error message no longer carries the endpoint's own words**. An endpoint's error text can echo what was sent (Ollama's "error parsing tool call: raw='{…}'" carries the model's arguments). `toEndpointError`'s errors and an error inside an endpoint's stream now say only the SDK's sentence, the status and the endpoint's code when that is a plain token; the endpoint's words are in the new `FadenstackError.endpointMessage` (cut to 300 characters, control characters removed), which the SDK never logs or shows, and `fromEndpoint` marks an error as the own AI's. A host that showed or parsed an endpoint's message reads `endpointMessage`, or shows `failureText`. The gateway's messages stay as they were. OWASP ASVS 5.0 V16.2.
- **The model hears that a No covers one call**: after a No on a card it is told "The person declined this call of 'x' and it was not run. Do not retry this call unless the person asks for it." (LangChain's form), and the person's reason after it, as before.
### Fixed

- **A request the app's own `fetch` refuses no longer says the server cannot be reached.** The client's transport, the sign-in, the pairing, the server check and the endpoint client made every rejection of the host's `fetch` a `FadenstackUnreachableError` (`EndpointUnreachableError`), so a guard of the app's own that refused a model request during a turn showed "The server cannot be reached. Is it running, and is the address right?". Only a network failure (the Fetch standard's `TypeError`, also from another realm) and a fetch's own timeout or abort are unreachable now, as in .NET, where only an `HttpRequestException` is. Any other error is a plain `FadenstackError` with the app's error as its `cause`: the panel says "Something went wrong. Try again.", and a retry, an offline check or a grant's refresh treats it as before.
- **"Remove my data" names an app that does not describe itself by its agent's name, not its id** (in the Office pane: "desktop-assistant", "console-assistant"). An app without an app description is recorded with its agent's name from the profile, in every language, so its own panel and every other app's list show that name; an app that describes itself keeps its own name, and the id stays the last fallback.
- **A server id that starts with `governed:` no longer shares the governed `standalone` person's data**. A server user id that is literally `governed:standalone` got the folder (.NET) or the store names (TS) of a governed person named `standalone`. An id that already starts with the marker now gets it once more (`governed:governed:standalone`, folder `users/governed.governed_standalone/`). Every other id keeps its folder and stores.
- The "Personal data protected" notice names each kind in the panel's language and without a plural to get wrong: "85 values kept from the model: location (38), person (21), IP address (4)" (German "Ort (38), Person (21), IP-Adresse (4)"). It used to show the detector's keys in lower case and in English in every language ("38 location, 4 ip address"). New in `UiStrings`: `piiTypes` (the 41 types the server's PII check knows, in all five languages), `piiItem` and `piiListSeparator`; a type without a word shows as its key in lower case, as before.
- "Stop everything" (`@fadenstack/ui-web/styles.css`, used by `StopEverythingButton` in `@fadenstack/ui-react` and `@fadenstack/ui-vue`) lays out as a row in a host's header: the root no longer takes the column, the full height and the panel's background of `.fdn-chat`, and the result line shows below the button, over what follows it like a menu and kept inside the panel the same way (`keepMenuInside`), so a narrow header keeps its height and its title (in a 420 px side panel the line beside the button took the title's room and grew the header); the line breaks only between words, no longer letter by letter. `v-keep-inside` (`@fadenstack/ui-vue`) takes an optional value: `v-keep-inside="shown"` measures only while it is true.
- The tool-mode, thinking, settings and history menus stay inside a narrow panel (`@fadenstack/ui-web`, `@fadenstack/ui-react`, `@fadenstack/ui-vue`): when a menu opened towards the start edge from a button near it would run past the panel (the tool mode at Chrome's 420 px), it opens towards the other side, and is narrowed to the panel's width if needed (new `keepMenuInside` in `@fadenstack/ui-web`; it sets inline styles only). `.fdn-menu-check` is `flex: none`, so the text of every entry starts at one x however long a description is.

### Security

- **Links in an answer open only for `http` and `https`.** A `mailto:` (an e-mail address too), `file:` or any other address
  in Markdown shows as text, so text from a model, a skill or an import cannot open the person's mail app with a prepared
  draft (OWASP ASVS 5.0 V1.2; OWASP LLM05). "Report a problem" opens its own mail link. The .NET SDK has the same rule.
- The CSV of a table download (`@fadenstack/ui`) and the CSV export of the record of tool calls (`@fadenstack/agents`) now put a cell with a semicolon in quotes, and put a leading apostrophe before `=`, `+`, `-`, `@`, tab or carriage return not only at the start of a cell but also after a `;` or `,` inside it. Excel in a German, French or Spanish locale splits a double-clicked CSV at `;`, so text after one could start a cell with `=` and run as a formula. OWASP ASVS 5.0 V1 (output encoding, 1.2.10).
- A governed server that names both tenant and user `standalone` no longer gets the stores of the person's own AI (`...:standalone:standalone`: chats, keys, skills, `localStorage` entries), and can no longer make "Remove my data" delete them. That person's stores are now `...:standalone:governed:standalone`; the standalone stores do not move, and no other person's stores change. OWASP ASVS 5.0 V8 (data protection: separation of one person's data from another's).
- The client logs a request's route as a template, as the .NET SDK does (`@fadenstack/client`, the `Route` field of `Request` and `RequestFailed`): every segment that is not a plain lower-case word shows as `{id}`, so `/v1/sessions/{id}/messages`. Before, it logged the whole path, so ids, file names and a key that some proxies keep in an endpoint's base path reached the host's logger, and with 0.3.1 the browser log and "Report a problem"'s "Copy details". OWASP ASVS 5.0 V16 (no sensitive data in logs).

## [0.3.0] - 2026-11-18

### Data fields

Fields added or changed since 0.2.x; no field is removed. A row marked Yes goes to the organisation's server, changes a default, or records what a person did, and a works agreement may need an update.

| Change | Field | Where | Mode | Purpose | Default and who can switch it | Retention | Works agreement? |
|---|---|---|---|---|---|---|---|
| Added | Manifest block `device`: `os`, `app_version`, `plugins[name, version, sha256]`, `mcp_programs` (always empty in a browser) | Sent to the organisation's server, `PUT /v1/agents/{agent}/manifest` | G | Tell the server the browser or Node platform, the app version and the app's plugins | On with the manifest; `useEventReporting(false)` stops it; `plugins` only if the app calls `describePlugins`; the person cannot switch it | Per the server's retention: Not determined | Yes |
| Added | Log event 2018 (an entry left out of `device`: kind and reason) | SDK log | G | Say which entry did not fit the server's limits | On; the app's logging settings | Per the app's log | No |
| Added | Events `tool.executed` and `approval.decided`, field `arguments_sha256` | Sent to the organisation's server, `POST .../events` | G | Identify the call's arguments by hash, without the arguments | Only where the profile lists `client_events.arguments_sha256`; the server's choice; the person cannot switch it | Per the server's event retention | Yes |
| Added | Approval answer, field `arguments_sha256` (a call the gateway holds) | Sent to the organisation's server, `POST .../approvals/{approvalId}` | G | Identify the held call's arguments by hash | Only where the profile lists `client_events.arguments_sha256`; the server's choice; the person cannot switch it | Per the server's event retention | Yes |
| Added | Record of tool calls: `seq`, `time`, `kind`, `app`, `agent`, `chat`, `turn`, `tool`, `class`, `source`, `server`, `decision`, `scope`, `outcome`, `arguments_sha256`, `prev`, `hash`, `seal` | IndexedDB `fadenstack-audit:<tenant>:<user>` (stores `entries`, `meta`) | G, S | Tamper-evident record for the person of what tools did; no prompt, answer, arguments or result | On for every agent; the app may replace it (`useAuditLog`); the person cannot switch it off | 180 days; IT sets 30 to 3650 with `auditRetentionDays`; the person deletes it with their data | Yes |
| Changed | Prompt and answer text in model hooks (`useHookContent`) | The app's hooks | G, S | Content reaches hooks only while content logging is on | Was: on whenever the app offered it. Now: off; the person switches it on for 15 minutes to 24 hours; IT can forbid it with `contentLogging` | Ends by itself, not kept across restarts; where the app sends the content: Not determined | Yes |
| Added | Log events 2083 and 2084 (content logging switched on or off, minutes, end time; no content) | SDK log | G, S | Show when content logging ran | On; the app's logging settings | Per the app's log | No |
| Added | Mark on copy: `data-ai-generated="<record id>"` and `title` on the copied HTML | The copied HTML on the clipboard; the plain text is unchanged | G, S | Mark AI-generated content the person copies (AI Act Art. 50(2)) | On with the provenance module; policy `refuse` blocks a copy that cannot be marked; the person cannot switch it | Stays in the copied content | No |
| Added | Provenance record and placement report for tool `copy`, sink `clipboard` (hashes, media type, edit kind; never the text) | Sent to the organisation's server, `POST /v1/agents/{agent}/provenance/records` and `.../placements` | G | Sign and report each copy | On with the mark on copy; set by the server's provenance policy; the person cannot switch it | Per the server's retention: Not determined | Yes |
| Added | Provenance record for each copy, signed on the device | IndexedDB `fadenstack-provenance` (key, records, placement log) | S | Same record without a server | On with the mark on copy; the person cannot switch it | Key and records: until deleted; placements: newest 2,000 | No |
| Added | Time-stamp request for a device-signed record (the signature's hash only) | Sent to `http://timestamp.digicert.com`, or the organisation's own time-stamp server | S | Prove when the record was made (RFC 3161) | On; IT sets `timestamping` to `on`, `off` or its own server; the person cannot switch it | Per the time-stamp server: Not determined | No |
| Added | The person's chats, kept in the browser | IndexedDB `fadenstack-sessions:standalone:standalone` | S | Chat history without a server | On; the person deletes chats or all data | Default 90 days and 50 chats; see the next row | No |
| Added | Old-chats setting: `autoDelete`, `maxAgeDays` (1 to 3650), `maxSessions` (1 to 10000) | IndexedDB `fadenstack-preferences:standalone:standalone`, store `retention` | S | Let the person choose when old chats go | On, 90 days, 50 chats; the person, or IT with `chatRetention` | Until the person changes it | No |
| Added | Field `endpoint_marking` on each endpoint answer's transcript entry | In the chat file or database above | S | Record what the endpoint says about its text watermark | On; the person cannot switch it | As the chat | No |
| Added | The chat request to the person's own model endpoint, and the endpoint check (`GET <endpoint>/models`); the key as `Authorization: Bearer` | Sent to the endpoint the person set: `POST <endpoint>/chat/completions`; presets name `api.openai.com`, `openrouter.ai`, `api.mistral.ai` and `localhost` ports | S | Answer from the person's own model; no Fadenstack server | Off until the person sets an endpoint; IT limits it with `standalone`, `endpoints`, `plainHttp` | Per the endpoint's operator: Not determined | No |
| Added | Endpoint address and key (`ConnectionStore`, `EndpointKeyStore`) | Kept by the app, not by the SDK | S | Remember the person's endpoint | The app's; the SDK writes none | Not determined (the app's) | No |
| Added | Web search settings: provider (Brave or SearXNG) and SearXNG address; the Brave key | IndexedDB `fadenstack-web-search:<tenant>:<user>` (key sealed) | G, S | Offer the `web_search` tool | Off until the person picks a provider; IT limits it with `webSearch`; with a server, the profile's `local_mcp.mode` must be `allow` | Until the person changes or removes it | No |
| Added | Web search request: the query (up to 400 characters); the Brave key as `X-Subscription-Token` | Sent to `https://api.search.brave.com/res/v1/web/search`, or `<SearXNG address>/search` | G, S | Search the web for the model | Asks below Auto; the person picks the provider | Per the provider: Not determined | No |
| Added | Log events 2080 to 2082 (provider, result count, duration, kind of failure; never the query) | SDK log | G, S | Show that a search ran or failed | On; the app's logging settings | Per the app's log | No |
| Added | The person's own skills and the skills turned off | IndexedDB `fadenstack-skills`, `fadenstack-skill-switches` (per person) | G, S | Keep the person's skills | On; with a server the profile's `local_skills` decides; IT limits it with `skills` | Until the person deletes a skill | No |
| Added | The person's MCP servers (HTTP only): address, on or off, trust mark, header names and values | IndexedDB `fadenstack-mcp:<tenant>:<user>` (header values sealed) | G, S | Keep the person's MCP servers | The person adds them; IT limits it with `mcp` | Until the person removes a server | No |
| Added | App record `{ app, agents, firstSeen, lastSeen }` | IndexedDB `fadenstack-apps:<tenant>:<user>` | G, S | Let "Remove my data" tell this app's data from another app's | On at each agent start; the person cannot switch it | As the app's data | No |
| Changed | Chats, "Allow always" and thinking level: from shared databases to one set per person; chats and approvals now encrypted with the person's key | IndexedDB `fadenstack-sessions:<tenant>:<user>`, `fadenstack-approvals:<tenant>:<user>`, `fadenstack-preferences:<tenant>:<user>`, `fadenstack-keys:<tenant>:<user>` | G | One set per person in a shared browser profile | On; no switch (without WebCrypto the records stay plain) | Unchanged | No |
| Changed | Keys `fadenstack.language`, `fadenstack.unmarkedNotice`, `fadenstack.prompts`: now one key per person | `localStorage`, `fadenstack.<name>:<tenant>:<user>` | G, S | Keep one person's panel choices apart | On; the app chooses these helpers | Until the person changes them or deletes their data | No |

### Added

- **The arguments of a call the gateway holds on the approval card** ([Approvals](docs/approvals.md#the-arguments-of-a-call-the-gateway-holds)). From core 0.7.1 rc22 the event of a held call carries its arguments text; `ApprovalRequest.arguments` now holds the members of the JSON object when the text is complete. A cut text, or one that is not a JSON object, is one read-only value (`ApprovalRequest.argumentsShortened`), and the card says "The arguments are shortened." (`ApprovalPart.argumentsNote`; five languages; React and Vue). An older gateway sends none: the card stays as it was.
- **The web sample on your own model** ([Samples](docs/samples.md#web-page-on-your-own-model)): `samples/web-standalone/`, a Vite page with the connection wizard, the chat panel, a tool that asks, content marking, Stop everything and "Your data in this browser". `npm run sample:web`, `npm run sample:web:build`.
- **The mark on copy** ([Marking AI-generated content: Copying an answer](docs/provenance.md#copying-an-answer), AI Act Art. 50(2)).
  `agent.markCopy({ text, html?, chat?, turn?, code?, file? })` marks what the person copies out of the chat through the
  provenance module's pipeline (the tool `copy`, the sink `clipboard` that carries `html-attribute`, the receipt of the turn):
  the HTML carries the mark, the plain text stays as it is, code and exempt content is recorded as exempt, and with the policy
  `refuse` a copy that cannot be marked is not made (`refused`; the chat says so in five languages). The chat's Copy, a copied
  table and a code block's Copy use it, and a chat saved as Markdown (`saveChatMarkdown`) is marked in its front matter (the sink
  `file`). An app with its own view of answers calls `markCopy` itself. `AnswerCopyMarker` and `AgentBuilder.useAnswerCopyMarker`
  are the seam (the provenance module sets it). Under each answer `turn.copyStatus` says "Copied" or why nothing was copied, in
  the React and Vue skins. Behaviour change: `turn.copy()`, `part.copyTable` and `part.copyCode` return a promise (a `CopyResult`).
- **Stop everything and the off-switch** ([Stop everything and the off-switch](docs/stop-everything.md)). `agent.stopAll()` (and
  `FadenstackAgent.stopAll(agents)`) stops every running turn in every open chat, answers a waiting card no, and ends every grant of the
  agent (the server's and the chats' "for this chat" approvals; "always" stays), also offline, and returns a `StopAllResult`. `chat.stop()`
  stops one chat's turn. `StopEverythingViewModel` and a `StopEverythingButton` in the React and Vue skins are the control for a toolbar,
  with no confirmation. A refresh the server refused ends a running turn at once; no tool call of it runs after. For core 0.7.1's
  off-switch: `ErrorCodes.agentDisabled`, `isAgentDisabled`, `AgentProfile.enabled`, `agent.turnedOff` with `onTurnedOffChange` and
  `checkAgain()`, and the outcome `"agent_disabled"`: an agent that is off stops its turns and ends its grants, refuses a new turn without
  a request, and makes no request but its events and manifest. The chat panel shows "Your organisation turned this agent off." with "Check
  again" and a disabled composer. `FakeGateway` has `turnOff()` and `turnOn()`.
- **What the app reports about the device** ([Tools and approvals: What your app reports about the device](docs/tools.md#what-your-app-reports-about-the-device)). The manifest the agent sends at start carries a `device` block: a short `os` (the browser's platform, or Node's type, release and architecture; never the whole user agent), the app's `app_version` and the plugins the app declares with the new `describePlugins(plugins)` (name, version and SHA-256 of each). Cut to the server's limits (`DEVICE_LIMITS`); an entry that does not fit is left out and logged (event 2018) by kind and reason. `mcp_programs` is always empty in a browser. `FakeGateway` checks the block as core 0.7.1 does and `deviceOf(agent)` returns it.
- **Content logging is off until the person switches it on for a time** ([Interop: Content logging](docs/interop.md#content-logging), 8.1).
  `agent.contentLogging` (`isOn`, `until`, `offered`, `canStart`, `onChanged`), `startContentLogging(ms)` (15 minutes to 24 hours)
  and `stopContentLogging()`; `ContentLoggingError` when the app did not offer it or the policy forbids it; the machine policy key
  `contentLogging` (`MachinePolicy.contentLogging`). It ends by itself, is not kept across restarts, and each start and stop is
  logged without content (event ids 2083, 2084).
  - `ContentLoggingSettingsViewModel` with `ContentLoggingSettings` (React and Vue), and the band in the chat
    (`chat.contentLogging`, `ContentLoggingBand`, "Content logging is on until 14:30. ...", Stop); texts in five languages.
- **The record of tool calls** ([The record of tool calls](docs/audit-log.md)). Every agent keeps a content-free, hash-chained, sealed
  record of what its tools did in the browser: one entry per tool call decision and outcome (the tool, its class, who or what let
  it run, the outcome, and `argumentsSha256`), in the person's own IndexedDB database (`fadenstack-audit`), written by every tab and app of
  the origin into the same log without forking the chain. `agent.verifyAudit()` finds a changed, deleted, swapped or forged
  entry; `agent.exportAudit("csv" | "html")` writes it readable; entries older than 180 days go (the machine policy's
  `auditRetentionDays`, 30 to 3650), the last one removed stays in a sealed anchor. `useAuditLog` replaces the log (an app whose server keeps the record passes a `MemoryAuditLog`); the record is durable for every agent, and a
  sealed head makes a cut-off end visible. The events `tool.executed` and `approval.decided` carry `arguments_sha256` only where the profile
  lists `client_events.arguments_sha256`; for a call the gateway holds (core rc22) the entry takes the gateway's `argumentsSha256`, or the hash of its
  `arguments` text, and the answer carries none; `FakeGateway` knows the fields and the feature. `MyDataSettingsViewModel`
  shows "Record of tool calls: N entries since `<date>`, intact" and exports it as a web page (`MyDataSaveRequest.kind` is `"audit"`);
  `exportMyData` holds it as `auditLog`; it is shared data, removed with "Remove all" or when no other app uses the person's data.
  Five languages; React and Vue.
- **Your data per app** ([Data on the device: Export and delete](docs/data-on-device.md#export-and-delete)). `deleteMyData` and
  `exportMyData` take `{ scope: "thisApp" | "allApps" }`: `thisApp` (the default) covers the calling app's chats, "Allow always" and
  thinking levels, and the person's shared data (skills, the MCP list, keys, provenance records, other settings, the data key) only
  when no other Fadenstack app in this browser uses it; `allApps` covers everything. `DataDeletion` gains `scope`, `otherApps`,
  `sharedDataKept` and `agentsKept`; `MyDataExport` gains `scope`, `app`, `otherApps` and `agentsKept`. `myDataApps()` lists the apps
  that use the person's data; each agent start records its app in the person's `fadenstack-apps` database (names and times, no
  content). **Behaviour change:** `deleteMyData()` and `exportMyData()` without a scope used to cover every app; pass
  `{ scope: "allApps" }` for that (an `AbortSignal` alone still works and means `thisApp`).
  - `MyDataSettingsViewModel` in `@fadenstack/ui`, with `MyDataSettings` in `@fadenstack/ui-react` and `@fadenstack/ui-vue`: the "Your
    data in this browser" control (export, remove, each removal asked first with what stays and why, a result line); 34 `myData…`
    texts in five languages, which say "in this browser" where the .NET SDK says "on this device".
- **Old chats are a setting** ([Sessions: Retention](docs/sessions.md#retention)). In standalone mode the person chooses whether old
  chats are deleted automatically, and the limits (days 1 to 3650, chats 1 to 10000; defaults on, 90 days, 50 chats, or the app's
  `useSessionRetention`); off keeps every chat until the person deletes it. In governed mode the server decides as before (the
  stricter of the app's limits and `local_retention`) and the person has no setting.
  - `FadenstackAgent.chatRetention` (`ChatRetentionState`: `control`, `autoDelete`, `maxAgeDays`, `maxSessions`, `canChange`),
    `setChatRetention(choice)`; the choice is kept per person in the `retention` store of `fadenstack-preferences` (that database
    is now version 2).
  - The machine policy may fix it: `chatRetention` (`MachinePolicy.chatRetention`); see [Machine policy](docs/machine-policy.md).
  - Pruning also runs when the agent starts and when the person turns it on or lowers a limit, never on a chat that is open;
    `IndexedDbSessionStore.prune`, `setRetention(undefined)` for off.
  - `ChatRetentionSettingsViewModel` in `@fadenstack/ui`, with `ChatRetentionSettings` in `@fadenstack/ui-react` and
    `@fadenstack/ui-vue`; 17 `chatRetention…` texts in five languages.

- **The export holds all the deletion removes, the `localStorage` helpers are per person, the skills module knows its person** (Found writing Data on the device): `exportMyData()` adds optional `databases` (preferences, skills and switches, provenance records and log, MCP servers without header values and with a clean address, the MCP audit log; read by an allowlist, never a key) and `localStorage`; `format` and `version` stay 1. `browserPreferences()` and `browserPromptStore()` keep `fadenstack.<name>:<tenant>:<user>` (`userLocalKey`), follow the agent's principal through the chat, and `deleteMyData()` removes the person's keys (counted in `storesCleared`); the standalone principal adopts the old shared key once. `skillsModule`'s default store and switches list nothing and refuse a change (`SkillsPersonUnknownError`) until the agent has read the profile that names the person. `@fadenstack/ui-web` now depends on `@fadenstack/agents`.
- **`@fadenstack/mcp`: local MCP servers over HTTP** (sdk/51 F05): `mcpModule({ store, servers, trustedServers })` attaches the person's HTTP MCP servers and the app's own, lists their tools as host tools (`source: "mcp"`, `server`: the label; held back behind `find_tool`; a name the SDK keeps is left out, the first server's tool of a name wins, both logged) and calls them (results fenced as untrusted data, hidden characters removed, long ones cut). The client is `@modelcontextprotocol/client` 2.4.0, pinned, main entry only, with `versionNegotiation: { mode: 'auto' }`: MCP 2026-07-28 first, 2025-11-25 as the fallback; `McpServerStatus.protocolVersion` says which. The hint rule (H4): a tool arrives unclassified; `destructiveHint: true` from any server makes it destructive (a floor); a `readOnlyHint` counts only from a server the person (standalone) or the administrator (governed) marked trusted; only they raise a tool to read or write (`toolClassFor`). Policy: governed follows the profile's `local_mcp.mode`, standalone the person's setting under the machine policy's `mcp` (forbidden, or the listed labels). The person's servers are in IndexedDB per principal (`fadenstack-mcp`), their header values sealed with the principal's WebCrypto key and removed by `deleteMyData`; `parseMcpConfig` and `McpModule.importConfig` read a pasted `mcpServers` or VS Code `servers` configuration, and everything arrives off and not reviewed (a program is listed as not possible in a browser). Typed errors: `McpConnectError`, `McpConfigError`, `McpPolicyError`, `McpStoreError`. `@fadenstack/agents` exports `browserSecretProtector` and `recordContext`, and `userDatabaseNames` names the new database. HTTP only: no stdio servers and no scan (see [parity](docs/parity.md)).
- **The skill editor's views** (sdk/51 F04): `SkillLibrary`, `SkillEditor` and `SkillDraft` in `@fadenstack/ui-react` (the Chrome agent's skin) and in `@fadenstack/ui-vue` (parity), in the wizard's column: the list with its source and "not reviewed" labels and switches, the editor with its checks as you type, a Markdown preview, the `faden.yaml` fields, the files and the Try panel, and the draft's plain statement that nothing is saved until Save; import is a zip file input and export a download (`browserSkillFiles()` in `@fadenstack/ui-web`, which also gains the `fdn-skills…` styles).
- **The skill editor's view models, store, checks, import and export** (sdk/51 F04, the third slice): `SkillLibraryViewModel`, `SkillEditorViewModel` and `SkillDraftViewModel` in `@fadenstack/ui` (headless, `Observable`); the contracts (`SkillWorkshop`, `SkillDocument`, `SkillIssueCode`, `SkillLimits`) and the strict SKILL.md reader and writer in `@fadenstack/agents`, so the UI package never imports a module; `StoreSkillWorkshop` (`skillsModule(...).workshop()`), the validator, the on/off switches (`SkillSwitches`, kept in the person's IndexedDB and honoured by the module) and zip import and export in `@fadenstack/skills`. The zip reader and writer are the SDK's own (stored and deflate through `DecompressionStream`, no dependency) with .NET's guards: traversal, absolute paths, backslashes, links, 1 MiB a file, 5 MiB in all, 100 files, 6 MiB compressed, the 100:1 bomb ratio. Nothing is written before every check passes and the person pressed Save or Import; an existing skill is replaced only after they confirm. 117 texts in five languages (`skill...`, one per check). A resource that is not text is refused (`BinaryFile`), as a skill is text in a browser's database.
- **`@fadenstack/skills`: Agent Skills on the device** (sdk/51 F04, the skills module and the `faden.yaml` pre-selection): `skillsModule({ bundled, store })` gives the agent `load_skill` and `read_skill_resource` (class `read`, no approval; `run_skill_script` is never offered and no script runs) and tells the model the skills it has, with its own loader where .NET runs Microsoft Agent Framework's `AgentSkillsProvider`. Bundled skills are in memory; the person's own are kept in IndexedDB per principal (`SkillStore`, `IndexedDbSkillStore`, `MemorySkillStore`; database `fadenstack-skills`, standalone as its own principal). A skill keeps the six standard SKILL.md fields (name and form, description up to 1,024, compatibility up to 500); one that breaks the rule is skipped and logged, the others stay. With a server local skills are on only when the profile's `local_skills.mode` is `allow` or `developer_mode` is true; standalone they are on unless the person or the machine policy turned them off (a machine policy that lists sources keeps only the bundled skills in a browser). A `faden.yaml` (32 KiB, 8 levels, no anchors, aliases or tags) filters, ranks and pre-loads by core's rules: the list, an `ACTIVE SKILL` block marked as information, the preferred tools as a hint; a skill named with `$slug` is pre-loaded even without one. Skill text never changes a tool's class, a mode or a grant. `@fadenstack/agents` exports `CORE_TOOL_SOURCE`, which the SDK's own packages mark their tool sources with to bring the reserved names; `@fadenstack/testing`'s `FakeAgent` gets `localSkills`.
- **The connection wizard's views** (sdk/51 F15): `ConnectionWizard` in `@fadenstack/ui-react` (the Chrome agent's skin) and in `@fadenstack/ui-vue` (parity), one view per `WizardStep` in a narrow column; the password and the key are read from an uncontrolled input and cleared at once, the app's step runs inside the click, and `@fadenstack/ui-web`'s styles gain the `fdn-wizard…` classes.
- **The connection wizard's texts in five languages** (sdk/51 F15, I15 step 3): 137 `wizard…` texts in `UiStrings` (English, German, French, Spanish, Simplified Chinese), copied from the .NET SDK's texts, and `ConnectionWizardViewModel` gets `services.strings` with the computed texts `addressErrorText`, `startFailureText`, `passwordFailureText`, `problemText`, `waitingText`, `signedInText`, `resultLines` and `connectedText`.
- **Typed sign-in errors and `checkServer`** (sdk/51 I15 §2, §4): `FadenstackPairingPageElsewhereError` (the server named a sign-in
  page on another address than its own), `FadenstackHttpsRequiredError` (plain http where https is required; a `TypeError`
  still, so existing catches keep working) and `FadenstackBadCredentialsError` (`LOGIN_BAD_CREDENTIALS`; a
  `FadenstackApiError`), thrown where the plain errors were. `checkServer({ server })` asks `/api/health` within
  `SERVER_CHECK_TIMEOUT_MS` (15 s): `not_fadenstack` for an answer that is not a JSON object, `redirect` for a redirect,
  `FadenstackUnreachableError` for no answer. There is no certificate error: a browser does not say.
- **The endpoint check names a model, and `EndpointCheck.placeOf`** (sdk/51 I15 §2, §3): an endpoint without a model lists the
  models and sends nothing to any of them; chat, usage, tool calls and pictures stay unknown until a model is named. `EndpointCheck.placeOf(url)` says `EndpointPlace.ThisComputer`,
  `LocalNetwork` or `Internet` by the host's spelling (a browser cannot resolve names, as .NET's `PlaceOfAsync` does).
- **`MachinePolicy`** ([Machine policy](docs/machine-policy.md)): one vocabulary for managed installs (`server`, `standalone`,
  `endpoints`, `plainHttp`, `mcp`, `skills`, `webSearch`, `timestamping`), read fail-closed (`MachinePolicy.from(object)`,
  `fromJson`; a Chrome extension hands it `chrome.storage.managed`), enforced by `AgentBuilder.useMachinePolicy`
  (`MachinePolicyError`, `EndpointPlainHttpRefusedError` reason `forbiddenByPolicy`), narrowing local MCP and skills with a
  server too; `agent.machinePolicy`; `timestamping` is `on` (DigiCert), `off` or the organisation's own server
  (`TimestampingPolicy`, `TimestampingMode`).
- **A key over plain http only to this computer** (owner, 14 Nov): `useEndpoint` sends a key over `http:` only to a host
  written `localhost`, `127.0.0.1` or `[::1]` (a browser cannot resolve names), never to the local network; a machine
  policy's `plainHttp: forbidden` forbids it too, and the check reports `KeyUnencryptedOnThisComputer`. A standalone
  agent built without the provenance module logs one warning (event 2054); the module is never loaded on its own.
- **Endpoint watermarks** (a standalone agent): the person's endpoint's text watermark is never switched off for text people
  read. `ChatOptions.unread` marks a call whose answer no person reads, and only then does a dialect with a switch send it
  (`EndpointDialect.watermarkSwitchOff`: vLLM, SGLang); each answer's transcript entry records `endpoint_marking`;
  `agent.endpointWatermark`, `EndpointCheck.watermarkOf` and `EndpointCheck.serverOf`; the provenance module's
  watermark layer relies on the endpoint (`endpoint-<server>`) and never claims more.
- **Records signed on the device** (@fadenstack/provenance): for an agent without a server the module chooses
  LocalProvenanceBackend: the server's record format (a compact ES256 JWS with kid device:<16 hex> and a self-signed
  certificate in x5c, hash_key_version 0), signed by a non-extractable WebCrypto key kept per principal in IndexedDB
  (DeviceSigner, DeviceSigner.verify), an RFC 3161 time-stamp from DigiCert by default whose token counts only when its CMS
  signature, a time-stamping certificate that chains to DigiCert's embedded root (or `timestampRoots`) and the nonce check
  out (`Rfc3161.grants`, now async), a local backup (every record kept with its token, `keptRecords()`; offline the
  labelled device clock and a queue that survives a restart, `flushTimestampQueue()`), and a placement log in IndexedDB
  that keeps the newest entries. provenanceModule({ localBackend }) sets it up;
  deleteMyData() removes its database.
- `AgentTokenProviderOptions.locks` (`LockManagerLike`, `navigator.locks` by default where there is one): contexts that
  share a token store (an extension's side panel and its service worker, several tabs) renew a sign-in one at a time.
- `TransportOptions.streamIdleTimeoutMs` and `FadenstackClientOptions.streamIdleTimeoutMs` (5 minutes): a streamed
  answer that sends nothing at all for that long is given up with a `FadenstackError`.
- `PairingStart.agentsLeft`: the agents asked for whose tokens this device has not collected yet.
- `@fadenstack/provenance` owns the words its marks show: `MarkStrings`, `builtInMarkStrings` and `markStringsFor` in
  English, German, French, Spanish and Simplified Chinese.
- `@fadenstack/ui-web`: `browserChatServices()`, the browser's four services for a chat view model in one object, and
  `browserOpenLink` (a new tab, `noopener,noreferrer`).
- `@fadenstack/ui`: `ChatHostServices` (the four services a host passes), and `storedPromptStore` with
  `KeyedTextStorage`, the prompt store's rules over any synchronous key-value storage.
- **The connection wizard's view model** (`@fadenstack/ui`, sdk/51 F15, I15): `ConnectionWizardViewModel`, one state machine
  for "Connect to my organisation" (the address rule, the server check, pairing with one approval for all of the app's
  agents, the password fallback) and "Use my own AI" (the acceptance and its record, presets and a typed address, plain http
  to the local network only after confirming and never with a key, the key straight into the key store, the check, the
  model), and for Settings > Connection; the same steps, transitions and commands as .NET's, as methods with a `can` flag
  each. The app gives a `ConnectionStore`, an `EndpointKeyStore`, its own `WizardStepHandler`s and its `WizardOptions`; the
  machine policy shapes the choices. `createServerSignIn`, `createEndpointChecker` and `createSystemClock` drive the SDK
  (`AgentPairing`, `loginWithPassword`, `checkServer`, `EndpointCheck`). The wizard names its enums as frozen consts
  (`WizardStep`, `WizardEntry`, `WizardOutcome`, `WizardPoint`, `ConnectionMode`, `AgentAccess`, `AddressProblem`,
  `StartFailure`, `PasswordFailure`). Two things are TypeScript's own: the app's step before an endpoint check (Chrome's host
  permission) runs inside the user gesture, before the command's first `await` where it can, and a pairing survives a
  closed side panel (`WizardOptions.pairingKeeper`: kept when the code shows, forgotten when the wait ends or is cancelled,
  resumed at the code on start while it has not expired). `placeOf` answers at once and there is no local search (a browser
  cannot resolve names or scan ports).
- **`AgentPairing.export` and `resume`** (`@fadenstack/client`): a pairing written out with its pairing code
  (`PairingExport`, a secret for session storage only, never a log or a file) and made again, so the wait for an approval
  can go on in a side panel that was closed and opened again. The saved pages must be on the server's own origin.

- **The host's own data in "Remove my data"** (`AgentBuilder.useHostData`, `HostData`): IndexedDB databases and
  `localStorage` key prefixes by name, and a callback for the rest; the removal takes them for both scopes, after the SDK's
  own, and `storesCleared` counts them. The web sample names its endpoint key store this way.
- **Pictures are judged by their first bytes** (`checkPicture`, `pictureTypeOf` in `@fadenstack/agents`): PNG, JPEG, WebP and
  GIF, as a Fadenstack gateway from 0.7.1 does. The gateway's refusals have names (`ErrorCodes.pictureTypeNotAllowed`,
  `pictureMissing`, `embedsNotAllowed`; `pictureRefusalOf`), and the panel says them in plain words, in five languages.
- `MyDataSettingsViewModel.refresh()`, which the React and Vue skins call each time the control is shown, and `whenShown`
  in `@fadenstack/ui-web` for a skin of one's own.
- `StopEverythingViewModel` clears its result line after `DEFAULT_STOP_RESULT_MS` (8 seconds; `clearAfterMs`, `clock`);
  `dispose()` stops the timer. The skins keep its live region in place, so the line is announced when it appears.
- `EndpointReport.thinksWhenOff` and `EndpointDialect.thinksWhenOff`: the model thinks although the off switch was sent;
  `AgentChatViewModel.offersReasoning`; `EndpointChecker.check` takes `EndpointCheckOptions`.
- About links to Fadenstack's *Help and contact* page (`https://fadenstack.com/support/`, `FADENSTACK_SUPPORT`), with `ref`
  (`<app>-about`) and `v` like its other links, in the five languages (`UiStrings.helpAndContact`).

### Changed

- **For a host's own tests:** "Stop everything" keeps an empty `role="status"` region in place (so its line is announced when it
  appears), and the composer has a hidden copy of the AI notice that its `aria-describedby` names. An unscoped
  `getByRole("status")` or `getByText(<the notice>)` now finds two elements; scope it to the part you mean.
- **Behaviour change:** `useHookContent()` now only means that the app *offers* content logging. The model hooks see message and
  answer text only while the person has switched content logging on (`startContentLogging`). A development setup calls
  `startContentLogging` itself.
- **`find_tool` is the SDK's own** (`FIND_TOOL_NAME`): read, needing no listing in the agent's contract (one that lists it
  with a `risk` still decides its class) and no server check per call; offered while any tool on request is left to find.
  A Fadenstack gateway from 0.7.1 takes it as read and never holds it back. **Breaking (unlikely to matter):**
  `addTools` refuses an app's tool named `find_tool`, and an app's tool source that brings one has it left out.
- **Breaking:** four more tool names are the SDK's own, for its coming tools: `load_skill`, `read_skill_resource`,
  `run_skill_script` (never offered) and `web_search`; all five are in `RESERVED_TOOL_NAMES`. `addTools`, a module's
  `configure`, and `OnRequestTools` (constructor and `set`) refuse an app's tool of one of these names with a
  `TypeError` (`OnRequestTools` used to drop a `find_tool` silently); rename it. An app's tool source that brings one has
  it left out, now logged (event 2016). A Fadenstack gateway gives these names the class of the SDK's tool, so an app's
  tool under one would be taken for it.
- A tool source's tool that loses its name to the app's own tool or to an earlier source is still left out, and is now
  logged with what won (event 2017).
- **Open-world calls ask below auto** (`OPEN_WORLD_ENFORCED` is now true). In `read_only` and `ask`, a call to a tool
  marked `openWorld` (or one the gateway marks `openWorld`) asks, a read one too; `auto` and `bypass` run it. Its card
  offers Allow for this chat at most: Allow always and time grants are not offered below `auto`, and an "always"
  saved before no longer answers it. `decideTool` takes the mark as a fourth argument; `conversationOnly` says when
  the rule applies. What such a tool is given leaves the organisation, and injected text can put private data into it.
  `@fadenstack/testing`: a `gatewayTool`'s `approval` can carry `openWorld`.

- **Breaking:** `AgentSession` (`@fadenstack/agents`) is now `ChatSession`, as in the .NET SDK, where the agent becomes
  a Microsoft Agent Framework `AIAgent` with an `AgentSession` of its own; only the name changes.
- **Breaking:** the SDK follows no redirects (`redirect: "manual"`). A 3xx answer, or a browser's opaque redirect, is a
  `FadenstackApiError` with the code `redirect`.
- **Breaking:** `@fadenstack/provenance` no longer depends on `@fadenstack/ui`, and a chat's `UiStrings` no longer serve
  as mark texts: pass `markStringsFor(...)` (or your own `MarkStrings`) as the module's `strings`.
- `AgentPairing.wait`: `invalid_grant` for an agent other than the first is a `FadenstackPairingAgentError` for that
  agent (it was "expired"); for the first agent of a pairing for several, a refusal is reported so too, and the first
  approved other agent is signed in on the way.

- **Breaking:** `AgentChatViewModel` has no browser default any more (`@fadenstack/ui` uses no browser API). Its
  options are required, and with them four services the host passes: `clipboard`, `openLink`, `saveFile` and
  `preferences` (`ChatHostServices`). A forgotten one is a type error, where before the browser's took its place
  unseen; outside a browser that lost the user's choices. In a web page, spread the browser's and override what your
  host does its own way:
  `new AgentChatViewModel(agent, approvals, { ...browserChatServices(), openLink: myOpener, prompts: browserPromptStore() })`.
  A host that passed some of the four and relied on the defaults for the rest now spreads `browserChatServices()` first.
  `prompts` stays optional: without a store the feature is absent, as before.

### Removed

- **Breaking:** `UiStrings.aiGenerated` and `UiStrings.aiGeneratedTitle` (now in `@fadenstack/provenance`).
- **Breaking:** `browserClipboard`, `browserSaveFile`, `browserPreferences` and `browserPromptStore` are no longer in
  `@fadenstack/ui`: they moved, unchanged, to `@fadenstack/ui-web`.

### Fixed

- **The connection wizard sends nothing to a model the person did not pick.** Before the pick, the check only lists the
  models; one model is taken and checked at once, several go to the pick, and only the picked model is checked. Before, the
  first listed model was probed, on the person's bill, and on Ollama a large model was loaded (live matrix F3).
- **Pictures work through the wizard.** The check of the picked model probes a picture, or reads what `/models` says the
  model takes in (`architecture.input_modalities`, OpenRouter), and an agent on the person's own model whose picture support
  is not known accepts a picture; only a known "no" refuses it (F2).
- **A thinking model is no longer called one that "can only talk".** The tool probe allows 1,024 tokens, and one that ends
  on the length limit without a call reads as not known, not as no tool calls (F9).
- **"Off" for a model that cannot stop thinking** (gpt-oss ignores `reasoning_effort: "none"`): the check notes it, Off
  then sends the model's lowest level, `low`, and the menu says "This model always thinks. Off uses its lowest level." (F10).
  Where the dialect sends no thinking switch (`openai-compatible`, `lm-studio`, Mistral), the thinking menu is not shown (F7).
- **A stop the person chose ends as stopped.** A turn that "Stop everything" ends (its stop leaves the chat's own signal
  untouched, so the stream ends with an `AbortError`) shows "Stopped", not "Something went wrong" (F6).
- "Your data" reads the record of tool calls each time it is shown, so its line is never stale (F5).
- "Stop everything"'s result line clears itself, so it no longer squeezes a narrow header's title for good.
- A mid-stream error's numeric `code` (OpenRouter sends `502`) is kept as its text (F8).
- The AI notice is also the message field's accessible description, so a screen reader says it when the field gets focus,
  at the first interaction (AI Act Art. 50(5)); before, Narrator reached it only six or seven items after the field.
- The web sample has one Settings gear: its "Your data in this browser" drawer opens from the panel's settings menu
  (`settingsExtra`), and "Remove my data" removes its endpoint key store too (F1, F4).
- **An approval answer lost on the way is sent once more.** Answering a call the gateway holds now waits 10 seconds for a
  word back, then sends the same answer once more when none came (no answer, the server unreachable, a proxy's 502, 503 or
  504). A Fadenstack gateway from 0.7.1 (`approvals.idempotent`) takes a repeated answer once; an older one answers the
  repeat of a taken answer 404, which now counts as taken. A 409 is never sent again. Before, a lost decline left the call
  waiting until the gateway's own timeout (5 minutes). Log event 2053 (`ApprovalAnswerRetried`).
- **A chat no longer loses its own grant to another chat's refresh.** The device's copy of grants took the server's list
  (or a stream's `faden.grants`) as it was when it was asked for; a grant made meanwhile in another chat, a Bypass
  started in parallel, was dropped from the copy, so that chat ran without it and its `stopBypass` could not end it at
  the server. The copy now keeps what the server answered this device after the list or snapshot was asked for.
- Two contexts that keep the same agent sign-in no longer sign each other out by renewing it at the same time.
- `packages/client/src/http/transport.ts` is UTF-8.

### Security

- An attachment's text cannot close its block: `<attachment` and `</attachment` inside it lose their bracket, as in .NET, so a
  page or file the person attached cannot end its block and speak outside it (OWASP ASVS 5.0 V1).
- A local MCP server's parameter schema reaches the model cleaned like its tool description: every `description`,
  `title` and `$comment` text, at any depth, without the characters that hide text, cut at 1,024 characters (OWASP ASVS
  5.0 V1).
- A picture is sent only when its first bytes show a PNG, JPEG, WebP or GIF, with the type the bytes show, not the one its
  data URL claims (OWASP ASVS 5.0 V5); the same check runs for pictures a host attaches itself.
- Releases are built with core's shared supply chain: an SBOM per package (CycloneDX 1.6, BSI TR-03183-2), the OSV scan
  with OpenVEX and CSAF, keyless cosign signatures and GitHub's attestations on the GitHub release, and npm publishes the same files with its provenance; a high-severity finding
  without a VEX statement stops a release before anything is published.
- No request follows a redirect, so a 307 or 308 can no longer send a request's body (chat text, a refresh token, a
  password, a pairing code) to another address (OWASP ASVS 5.0 V12).
