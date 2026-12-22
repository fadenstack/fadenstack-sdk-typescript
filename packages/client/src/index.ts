export { FadenstackClient, type FadenstackClientOptions } from "./client.js";
export {
  FadenstackError,
  FadenstackUnreachableError,
  FadenstackApiError,
  FadenstackAuthenticationError,
  FadenstackPermissionError,
  FadenstackRateLimitedError,
  FadenstackStreamError,
  FadenstackSignInRequiredError,
  FadenstackPairingPageElsewhereError,
  FadenstackHttpsRequiredError,
  FadenstackBadCredentialsError,
  ErrorCodes,
  isImagesDisabled,
  pictureRefusalOf,
  type PictureRefusal,
  isAgentDisabled,
  isAbortError,
} from "./errors.js";
export {
  AgentTokenProvider,
  MemoryTokenStore,
  forgetSignIn,
  StaticTokenProvider,
  loginWithPassword,
  readTokenSet,
  type AgentTokenProviderOptions,
  type LockManagerLike,
  type PasswordLoginOptions,
  type SignedInUser,
  type TokenProvider,
  type TokenSet,
  type TokenStore,
} from "./auth/tokens.js";
export { SERVER_CHECK_TIMEOUT_MS, checkServer, type ServerCheckOptions } from "./auth/serverCheck.js";
export {
  AgentPairing,
  FadenstackPairingAgentError,
  FadenstackPairingDeniedError,
  FadenstackPairingExpiredError,
  FadenstackPairingUnsupportedError,
  MAX_PAIRING_AGENTS,
  PairingStart,
  type AgentPairingOptions,
  type PairingClient,
  type PairingExport,
  type PairingProgress,
  type PairingResult,
  type PairingStartOptions,
  type PairingState,
  type PairingWaitOptions,
} from "./auth/pairing.js";
export {
  ClientLog,
  consoleLogger,
  defineLog,
  noLogger,
  writeLog,
  type FadenstackLogger,
  type LogDefinition,
  type LogEvent,
  type LogLevel,
  type LogScope,
  type LogValue,
} from "./logging.js";
export { toAgentToolList, type AgentToolInfo } from "./serverTools.js";
export { BYPASS_SUPPORTS, CLIENT_SUPPORTS_HEADER, FadenstackTransport, jsonRequest, type FetchLike, type RequestSpec, type TransportOptions } from "./http/transport.js";
export { parseError, toApiError, retryAfterMs, type ParsedError } from "./http/errorReader.js";
export { FadenstackChatClient, StreamAssembler, requestBody, toolCall, toFadenstackEvent, type ChatClientSettings } from "./chat/chatClient.js";
export { readSse, SSE_ENDPOINT_LIMITS, SSE_GATEWAY_LIMITS, type SseEvent, type SseLimits } from "./chat/sse.js";
export {
  eventKind,
  type ChatMessage,
  type ChatOptions,
  type ChatResponse,
  type ChatStreamer,
  type ChatUpdate,
  type ContentPart,
  type EndpointMarking,
  type FadenstackEvent,
  type FinishReason,
  type JsonSchema,
  type ReasoningEffort,
  type ToolCall,
  type ToolDefinition,
  type Usage,
  type WireToolCall,
} from "./chat/types.js";
export { isRefusal, readNotice, type ChatOutcome, type GovernanceNotice } from "./governance.js";
export { SERVER_KEY_LENGTH, SERVER_USER_PREFIX, isServerUserId, normalizedServerUrl, serverKey, serverUserId } from "./serverKey.js";
export {
  GOVERNED_USER_MARKER,
  toAgentProfile,
  toLocalRetention,
  toWireEvent,
  type AgentClientEvent,
  type AgentProfile,
  type ApprovalSettings,
  type BypassSettings,
  type StepUpSettings,
  type ToolModeSettings,
  type ApprovalLevel,
  type AnswerScope,
  type StandingApproval,
  type AgentPrincipal,
  type LocalRetention,
  type ApprovalDecidedEvent,
  type LocalMcpAttachedEvent,
  type LocalMcpPlainHttpEvent,
  type ServerFeatures,
  type SessionStatsEvent,
  type SkillList,
  type SkillOption,
  toSkillList,
  type ToolContractEntry,
  type ToolExecutedEvent,
} from "./models.js";
export { AgentResource, MAX_EVENTS_PER_REPORT, HOST_TOOL_DISPATCH_FEATURE, type HostToolCheck, type HostToolDecision } from "./resources/agent.js";
export { toAgentGrant, toAgentGrants, type AgentGrant, type GrantRequest, type GrantExtension, type GrantTarget, type GrantScope, type GrantStepUp, type GrantList,
  type GrantReport, type StepUpStarted, type StepUpProof, type StepUpPoll } from "./grants.js";
export { AgentProvenanceResource, ProvenanceResource, toProvenancePolicy, toSignedRecord } from "./resources/provenance.js";
export {
  COMPOSITE_WITH_TRAINED_ALGORITHMIC_MEDIA,
  DEFAULT_EXEMPT_EDIT_KINDS,
  DEFAULT_PROVENANCE_POLICY,
  EDIT_KINDS,
  MARKED_EDIT_KINDS,
  MARK_LAYERS,
  PLACEMENT_FAILURE,
  PROVENANCE_CONTRACT,
  REASON_CODES,
  TRAINED_ALGORITHMIC_MEDIA,
  digitalSourceType,
  isEditKind,
  isReasonCode,
  placementFailure,
  type Anchors,
  type DetectorInfo,
  type EditKind,
  type GenerationReceipt,
  type LayerOutcome,
  type LengthClass,
  type MarkLayer,
  type ModelInfo,
  type PlacementReport,
  type ProvenancePolicy,
  type ProvenanceRecordPayload,
  type ReasonCode,
  type RecordRequest,
  type SignedReceipt,
  type SignedRecord,
  type SystemInfo,
  type VerifyFinding,
  type VerifyRequest,
  type VerifyResult,
  type WatermarkStatus,
} from "./provenance/contract.js";
export { bytesSha256, normalizeText, textSha256 } from "./provenance/hash.js";
export {
  RECEIPT_EVENT,
  RECEIPT_HEADER,
  readReceiptEvent,
  readReceiptHeader,
  receiptIdOf,
  type ReceiptNote,
} from "./provenance/receipts.js";
export {
  createAgent,
  listModels,
  type AgentDefinition,
  type CreateAgentOptions,
  type CreatedAgent,
  type ListModelsOptions,
} from "./resources/agentSetup.js";
export {
  SDK_LANGUAGE,
  SDK_VERSION,
  toWireManifest,
  type AppManifest,
  type ManifestContext,
  type ManifestDevice,
  type ManifestMcpProgram,
  type ManifestPlugin,
  type ManifestTool,
  DEVICE_LIMITS,
  SHA256_PATTERN,
} from "./manifest.js";
export {
  OPEN_WORLD_ENFORCED,
  TOOL_MODES,
  TOOL_MODE_HEADER,
  conversationOnly,
  decideTool,
  effectiveToolClass,
  narrowestMode,
  parseToolClass,
  parseToolMode,
  type ToolClass,
  type ToolMode,
  type ToolModeDecision,
} from "./tools/toolModes.js";

// The person's own model endpoint (sdk/51 F03; standalone mode). .NET: Fadenstack.Endpoints.
export {
  EndpointDialect,
  EndpointPreset,
  EndpointServer,
  type KeyHeader,
  type MaxTokensField,
  type ModelEndpoint,
  type ThinkingSwitch,
  type WatermarkSwitchOff,
} from "./endpoints/endpoint.js";
export { endpointBase, endpointChatCompletions, endpointModels, endpointOrigin, endpointRoot, endpointRoute } from "./endpoints/endpointUrl.js";
export { hostScope, type AddressScope } from "./endpoints/hostScope.js";
export {
  EndpointContextLengthError,
  EndpointKeyRejectedError,
  EndpointModelNotFoundError,
  EndpointNotCompatibleError,
  EndpointOriginRefusedError,
  EndpointPlainHttpRefusedError,
  EndpointUnreachableError,
  ServerCertificateError,
  type PlainHttpRefusal,
} from "./endpoints/endpointErrors.js";
export { ENDPOINT_PASS_THROUGH, endpointRequest, isDeterministic, isUnread, parseWatermarkHeader } from "./endpoints/endpointWire.js";
export { SERVER_MAX_BODY_BYTES, readBodyText } from "./http/boundedBody.js";
export { EndpointTransport, checkPlainHttp, parseEndpointError, toEndpointError, ENDPOINT_MAX_BODY_CHARS, type EndpointRequest } from "./endpoints/endpointTransport.js";
export { DirectChatClient } from "./endpoints/directChatClient.js";
export { TextWatermark, TextWatermarks, type EndpointWatermarkStatus } from "./endpoints/textWatermarks.js";
export {
  EndpointCheck,
  EndpointPlace,
  EndpointProblem,
  EndpointReport,
  byHost as endpointServerByHost,
  type EndpointCheckOptions,
  type EndpointReportData,
} from "./endpoints/endpointCheck.js";
