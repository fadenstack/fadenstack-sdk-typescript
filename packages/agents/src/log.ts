import { defineLog } from "@fadenstack/client";

/** The category of everything the agent logs. */
export const AGENT_LOG_CATEGORY = "Fadenstack.Agents";

/**
 * What the agent logs: names, ids, counts, durations and outcomes -- never a prompt, an answer, reasoning, attachment text,
 * tool arguments or results, a token, a secret, or who the user is. Event ids 2000-2099, the .NET SDK's
 * (`Fadenstack.Agents.Log`); the ones that belong to files on a disk (data export, adoption, transcripts kept in memory)
 * have no use in a browser and are not here.
 */
export const AgentLog = Object.freeze({
  profileLoaded: defineLog(AGENT_LOG_CATEGORY, 2000, "ProfileLoaded", "information",
    "Agent {Agent} loaded: version {Version}, edition {Edition}, {FeatureCount} features, user partition {UserPartition}"),
  toolsSettled: defineLog(AGENT_LOG_CATEGORY, 2001, "ToolsSettled", "information",
    "Agent {Agent} tools settled: {HostTools} host, {SourceTools} from sources, {Dropped} dropped by the contract"),
  toolDropped: defineLog(AGENT_LOG_CATEGORY, 2002, "ToolDropped", "warning", "Host tool {Tool} is not in the agent's contract and was dropped"),
  earlierLogRemoved: defineLog(AGENT_LOG_CATEGORY, 2019, "EarlierLogRemoved", "information",
    "{Logs} earlier log of this device held nothing but the SDK's own entries and was removed unopened"),
  bypassMode: defineLog(AGENT_LOG_CATEGORY, 2003, "BypassMode", "warning",
    "Agent {Agent} is set to bypass mode, which this server does not allow: every tool call that would ask still asks; bypass mode never answers the gateway's own tools"),
  profileRereadFailed: defineLog(AGENT_LOG_CATEGORY, 2009, "ProfileRereadFailed", "warning",
    "Agent {Agent} could not read its profile again ({ErrorType}); the one held stays"),
  turnStarted: defineLog(AGENT_LOG_CATEGORY, 2010, "TurnStarted", "information",
    "Turn {TurnId} of conversation {ConversationId} started in tool mode {ToolMode} with {Attachments} attachments"),
  turnEnded: defineLog(AGENT_LOG_CATEGORY, 2011, "TurnEnded", "information",
    "Turn {TurnId} of conversation {ConversationId} ended {Status} ({Outcome}) after {Rounds} rounds in {DurationMs} ms, tool mode {ToolMode}"),
  modelRequest: defineLog(AGENT_LOG_CATEGORY, 2012, "ModelRequest", "debug",
    "Model request {Round} of turn {TurnId} answered with {ToolCalls} tool calls in {DurationMs} ms"),
  toolsRefreshed: defineLog(AGENT_LOG_CATEGORY, 2013, "ToolsRefreshed", "information",
    "Agent {Agent} asked {Sources} changed tool sources again: {Tools} tools now"),
  toolsRefreshFailed: defineLog(AGENT_LOG_CATEGORY, 2014, "ToolsRefreshFailed", "warning",
    "Agent {Agent} could not ask a changed tool source again ({ErrorType}); it keeps the tools it had"),
  toolNameReserved: defineLog(AGENT_LOG_CATEGORY, 2016, "ToolNameReserved", "warning",
    "A tool source's tool {Tool} was left out: the name is the SDK's own"),
  toolNameTaken: defineLog(AGENT_LOG_CATEGORY, 2017, "ToolNameTaken", "warning",
    "A tool source's tool {Tool} was left out: {Winner} has that name"),
  /** The device block of the manifest left an entry out (kind and reason only, never the entry): sdk/51 8.3. */
  deviceEntryDropped: defineLog(AGENT_LOG_CATEGORY, 2018, "DeviceEntryDropped", "warning",
    "A {Kind} was left out of the device report: {Reason}"),
  toolCall: defineLog(AGENT_LOG_CATEGORY, 2020, "ToolCall", "information",
    "Tool {Tool} ({ToolClass}, {Source}) ended {Outcome} in {DurationMs} ms, approval {Approval}"),
  approval: defineLog(AGENT_LOG_CATEGORY, 2021, "Approval", "information",
    "Approval for {Tool} ({ToolClass}): {Approval}, asked {Asked}, waited {WaitMs} ms"),
  notice: defineLog(AGENT_LOG_CATEGORY, 2030, "Notice", "information",
    "Governance notice {Outcome} at stage {Stage}, category {Category}, code {Code}, decision {DecisionId}"),
  approvalAnswerRetried: defineLog(AGENT_LOG_CATEGORY, 2053, "ApprovalAnswerRetried", "warning",
    "An approval answer got no word back ({Kind}); it is sent once more"),
  /** sdk/51 F10 (owner, 14 Nov): `build()` says once that a standalone agent goes without the provenance module. */
  noProvenanceModule: defineLog(AGENT_LOG_CATEGORY, 2054, "NoProvenanceModule", "warning",
    "Agent {Agent} runs on its own model endpoint without the provenance module: what it places in documents carries no mark. Add @fadenstack/provenance (builder.use(provenanceModule()))"),
  /** sdk/51 F07: an app's hook threw; it counts as "go on". The hook's name and the error's type, never the message. */
  hookFailed: defineLog(AGENT_LOG_CATEGORY, 2060, "HookFailed", "warning", "A hook ({HookType}) threw {ErrorType}; the call goes on as the policy decided"),

  // Content logging (8.1): when it was switched on or off and when it ends; never any content.
  contentLoggingStarted: defineLog(AGENT_LOG_CATEGORY, 2083, "ContentLoggingStarted", "information",
    "Agent {Agent}: content logging was switched on for {Minutes} minutes, until {Until}"),
  contentLoggingStopped: defineLog(AGENT_LOG_CATEGORY, 2084, "ContentLoggingStopped", "information",
    "Agent {Agent}: content logging is off ({How}); it was set to end at {Until}"),

  // web_search (sdk/51 F06): the provider, a count, a duration and the kind of failure; never the query, a result or the key.
  webSearchRan: defineLog(AGENT_LOG_CATEGORY, 2080, "WebSearchRan", "information", "A web search with {Provider} found {Count} results in {DurationMs} ms"),
  webSearchFailed: defineLog(AGENT_LOG_CATEGORY, 2081, "WebSearchFailed", "warning", "A web search with {Provider} failed ({Kind})"),
  webSearchOff: defineLog(AGENT_LOG_CATEGORY, 2082, "WebSearchOff", "debug", "Web search is not offered ({Reason})"),

  // Compaction part A (sdk 0.3.1-rc.4): counts only.
  contextRetried: defineLog(AGENT_LOG_CATEGORY, 2095, "ContextRetried", "information",
    "Turn {TurnId}, round {Round}: the model refused the request as longer than its window; built again at 75% of the history budget"),
  fixedPartsLarge: defineLog(AGENT_LOG_CATEGORY, 2096, "FixedPartsLarge", "warning",
    "The instructions and tool definitions take about {Tokens} tokens of the model's {Window}-token window, more than 30%: little is left for the chat"),
  readBackRemovedByStage: defineLog(AGENT_LOG_CATEGORY, 2097, "ReadBackRemovedByStage", "warning",
    "A chat stage of the app took read_result out of the request: the history keeps earlier results whole or cut and does not point to it. A stage that narrows the tools should keep read_result, which reads only this chat's own transcript; the SDK's other tools are the app's call"),
  // An empty answer (sdk 0.3.1-rc.4): counts only.
  nudged: defineLog(AGENT_LOG_CATEGORY, 2098, "Nudged", "information",
    "Turn {TurnId}, round {Round}: the model stopped without an answer after tool results; it is asked once more"),
  emptyAnswer: defineLog(AGENT_LOG_CATEGORY, 2099, "EmptyAnswer", "information",
    "Turn {TurnId}, round {Round} ended without an answer: finish {Finish}, {PromptTokens} prompt and {CompletionTokens} completion tokens, asked again {Nudged}"),
  textCall: defineLog(AGENT_LOG_CATEGORY, 2031, "TextCall", "information",
    "Turn {TurnId}, round {Round}: the model wrote a tool's arguments as text, not as a call; it is asked once more"),
  // An honest end (sdk 0.3.1, doc 55 S-A and S-B).
  roundLimitAccount: defineLog(AGENT_LOG_CATEGORY, 2032, "RoundLimitAccount", "information",
    "Turn {TurnId} reached its limit of {Rounds} rounds; the model is asked once more, without tools, for an account"),
  repeatedFailure: defineLog(AGENT_LOG_CATEGORY, 2033, "RepeatedFailure", "information",
    "Turn {TurnId}: {Tool} failed {Failures} times with the same arguments; its result says to change them"),

  // The off-switch and "Stop everything" (core 0.7.1, release plan 8.3 and 8.11): the agent's slug and counts, never content (ASVS 5.0 V16).
  agentTurnedOff: defineLog(AGENT_LOG_CATEGORY, 2090, "AgentTurnedOff", "warning",
    "Agent {Agent} was turned off by the organisation: its turns stopped and its grants ended"),
  stoppedEverything: defineLog(AGENT_LOG_CATEGORY, 2091, "StoppedEverything", "information",
    "Agent {Agent} stopped everything: {Turns} turns stopped, {Grants} grants ended, {NotTold} the server was not told about"),
  /** sdk/51 8.10: a tool call could not be written to the person's audit log; the call goes on and the next check reports the gap. */
  auditNotWritten: defineLog(AGENT_LOG_CATEGORY, 2085, "AuditNotWritten", "warning",
    "A tool call could not be written to the audit log ({Kind}); the call goes on and the next check of the log reports the gap"),
  auditNotPruned: defineLog(AGENT_LOG_CATEGORY, 2086, "AuditNotPruned", "warning", "Old entries of the audit log could not be removed ({Kind})"),
  auditInMemory: defineLog(AGENT_LOG_CATEGORY, 2087, "AuditInMemory", "warning", "Agent {Agent} has no IndexedDB here: its record of tool calls stays in memory for the run"),
});
