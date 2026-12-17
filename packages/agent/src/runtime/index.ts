export {
  AgentManifestSchema,
  AgentAppConfigSchema,
  AgentShellConfigSchema,
  McpEndpointConfigSchema,
  loadAgentManifest,
  type AgentManifest,
  type ResolvedAgentManifest,
} from "./manifest.js";

export {
  isBwrapAvailable,
  probeBwrap,
  buildSandboxEnv,
  buildBwrapArgs,
  buildSandboxShellArgs,
  createSandboxedShellScript,
  type SandboxOptions,
  type SandboxShellArgs,
} from "./sandbox.js";

export {
  BEAT_LENSES,
  BEAT_LENS_INSTRUCTIONS,
  SESSION_LENSES,
  SESSION_LENS_INSTRUCTIONS,
  LENSES,
  LENS_INSTRUCTIONS,
  loadWorkspaceSpecContext,
  createBeatLens,
  type BeatLens,
  type BeatLensOptions,
  type BeatView,
  type BeatLensId,
  type SessionLensId,
  type LensId,
  type LensQa,
  type SessionQa,
  type SessionIntrospectionView,
  type RunningTurn,
} from "./beats.js";

export {
  DEFAULT_CLASSIFIER_MODEL,
  DEFAULT_MYCEL_DECISION_MODEL,
  BEAT_CLASSIFIER_QUESTIONS,
  INTENT_TITLE_SYSTEM_PROMPT,
  cleanThreadTitle,
  heuristicIntentTitle,
  generateIntentTitle,
  heuristicClassifyBeat,
  createClassifierBeatsHandler,
  type TurnStatus,
  type BeatQuality,
  type BeatClassification,
  type BeatQaItem,
  type ClassifiedBeatItem,
  type RawConversationBeat,
  type GenerateIntentTitleOptions,
  type GeneratedIntentTitle,
  type CreateClassifierBeatsHandlerOptions,
} from "./classifier-beats.js";

export {
  attachTerminalWebSocket,
  type AttachTerminalWebSocketOptions,
  type TerminalWebSocketHandler,
} from "./terminal.js";

export {
  createAgentMcpHandler,
  type AgentMcpServerOptions,
  type AgentMcpSurface,
  type CreateAgentMcpHandlerParams,
} from "./mcp.js";

export {
  DEFAULT_SHELL_COMPONENTS,
  serveAgent,
  type ConnectedEndpoint,
  type ServeAgentOptions,
  type RunningAgentServer,
  type ThreadMetadataRecord,
  type ThreadTitleSource,
  type SetThreadTitleResult,
} from "./server.js";

export {
  extractModelMessageText,
  extractModelMessageThinking,
  hasRunningTool,
  observeLiveGeneration,
  type LiveGenerationHandlers,
} from "./live.js";

export {
  createOpenAiCompletionsHandler,
  type OpenAiClientDisconnectContext,
  type OpenAiCompletionsHandler,
  type OpenAiCompletionsHandlerOptions,
} from "./openai-compat.js";

export {
  startSubstrateGallery,
  GALLERY_CATALOG,
  type GalleryItemMeta,
} from "./gallery.js";

export {
  MAX_CHAT_BODY_BYTES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_PREVIEW_FRAMES_PER_ATTACHMENT,
  classifyAttachmentMime,
  parseChatAttachmentInputs,
  ingestChatAttachments,
  buildMultimodalUserInput,
  summarizeTurnPrompt,
  extractUserMessageParts,
  createDiskAttachmentStore,
  createMemoryAttachmentStore,
  type ChatAttachmentKind,
  type ChatAttachmentPreviewFrameInput,
  type ChatAttachmentInput,
  type ChatAttachmentView,
  type IngestedChatAttachment,
  type AttachmentStoreRecord,
  type AttachmentStore,
} from "./attachments.js";
