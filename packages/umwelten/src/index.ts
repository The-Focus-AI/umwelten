/**
 * `umwelten` — Meta-package re-exporting Umwelten's Pi extensions,
 * multi-model evaluations, session sensemaking, DurableAgents, and protocols.
 */

// ── @umwelten/pi (Pi extension + direct @earendil-works/pi-ai helpers) ──
import { umweltenPiExtension as registerUmweltenPiExtension } from "@umwelten/pi";

/**
 * The part of Pi's `ExtensionAPI` (from `@earendil-works/pi-coding-agent`)
 * that `umweltenPiExtension` calls. Declared structurally so the published
 * types don't import pi-coding-agent, which isn't a dependency of this
 * package and whose own declarations fail `skipLibCheck: false`. A real
 * `ExtensionAPI` satisfies it.
 */
export interface UmweltenPiExtensionHost {
  registerTool(tool: unknown): void;
  registerCommand(name: string, command: unknown): void;
}

/** Registers umwelten's session-search, Exploration, and promotion tools on a Pi host. */
export const umweltenPiExtension: (pi: UmweltenPiExtensionHost) => void =
  registerUmweltenPiExtension as (pi: UmweltenPiExtensionHost) => void;

export {
  loadEnv,
  findNearestEnvFile,
  getPiModels,
  loadPiModelsJsonInto,
  registerPiProvider,
  parseModelSpecString,
  formatModelSpecString,
  resolvePiModel,
  runPiTurn,
  runPiStructuredObject,
  tool,
} from "@umwelten/pi";
export type {
  ModelSpec,
  ExecutableTool,
  ExecutedToolCall,
  PiTurnResult,
  RunPiTurnInput,
} from "@umwelten/pi";

// ── @umwelten/sessions (Explorations, ripgrep search, beats, promotion) ─
export {
  initializeAdapters,
  getAdapterRegistry,
  PiSessionAdapter,
  PiDurableSessionAdapter,
  ClaudeCodeAdapter,
  CursorAdapter,
  projectSessions,
  projectSessionEntry,
  searchSessions,
  messagesToBeats,
  formatBeatToolSummary,
  classifyReflectionAnswer,
  extractTitle,
  PromotionRouter,
  writeAgentReflection,
  writeProjectFact,
  writeSavedReflection,
  writeArtifact,
  SavedExplorationStore,
} from "@umwelten/sessions";
export type {
  SourceSession,
  SourceSessionKind,
  Exploration,
  ExplorationKind,
  NormalizedSession,
  NormalizedMessage,
  ConversationBeat,
  PromotionTarget,
  PromotionDecision,
  PromotionResult,
} from "@umwelten/sessions";

// ── @umwelten/agent (DurableAgent & AgentHost on pi-durable) ────────────
export {
  DurableAgent,
  AgentHost,
  bridgeUmweltenToolsToExtension,
  bridgeMcpClientToExtension,
  ConversationAnnotationsDoc,
  ConversationUIResourcesDoc,
  createCronScheduleExtension,
  createRepoScopeExtension,
  createTurnFanoutExtension,
  createUiResourcesExtension,
  AgentCronTask,
  AgentSchedulesDoc,
  // `ui://` views: a tool returns `withUIResources(result, [buildAgentUIResource(...)])`
  withUIResources,
  buildAgentUIResource,
  extractUIResources,
  stripUIResources,
  uiResourceToMcpContent,
  uiResourceToA2APart,
  UI_OUTPUT_MODE,
  UI_RESOURCE_RESULT_KEY,
  // MCP skills loaded into a conversation, gated by operator approval
  createMcpSkillsExtension,
  answerMcpSkillApproval,
  deactivateMcpSkill,
  getActiveMcpSkills,
  ActiveMcpSkillsDoc,
  McpSkillApprovalSignal,
  // Self-contained Agent Runtime (manifest, bwrap sandbox, Beat Lens, HTTP server)
  AgentManifestSchema,
  AgentAppConfigSchema,
  AgentShellConfigSchema,
  McpEndpointConfigSchema,
  loadAgentManifest,
  isBwrapAvailable,
  buildSandboxEnv,
  buildBwrapArgs,
  buildSandboxShellArgs,
  createSandboxedShellScript,
  BEAT_LENSES,
  BEAT_LENS_INSTRUCTIONS,
  SESSION_LENSES,
  SESSION_LENS_INSTRUCTIONS,
  LENSES,
  LENS_INSTRUCTIONS,
  loadWorkspaceSpecContext,
  createBeatLens,
  attachTerminalWebSocket,
  createAgentMcpHandler,
  DEFAULT_SHELL_COMPONENTS,
  serveAgent,
  extractModelMessageText,
  hasRunningTool,
  observeLiveGeneration,
  createOpenAiCompletionsHandler,
} from "@umwelten/agent";
export type {
  DurableAgentOptions,
  AgentHostOptions,
  AgentUIResource,
  BuildUIResourceInput,
  McpEmbeddedResource,
  McpToolSource,
  ActiveMcpSkill,
  McpSkillsExtensionOptions,
  PendingMcpSkillApproval,
  AnnotationRecord,
  DurableScheduleSpec,
  RepoScopeExtensionOptions,
  ScheduleDocState,
  TurnAnnotationProbe,
  TurnFanoutExtensionOptions,
  AgentConfig,
  AgentManifest,
  ResolvedAgentManifest,
  SandboxOptions,
  SandboxShellArgs,
  BeatLens,
  BeatLensOptions,
  BeatView,
  BeatLensId,
  SessionLensId,
  LensId,
  LensQa,
  SessionQa,
  SessionIntrospectionView,
  RunningTurn,
  AttachTerminalWebSocketOptions,
  TerminalWebSocketHandler,
  AgentMcpServerOptions,
  AgentMcpSurface,
  CreateAgentMcpHandlerParams,
  ConnectedEndpoint,
  ServeAgentOptions,
  RunningAgentServer,
  LiveGenerationHandlers,
  OpenAiClientDisconnectContext,
  OpenAiCompletionsHandler,
  OpenAiCompletionsHandlerOptions,
} from "@umwelten/agent";

// ── @umwelten/substrate (Composability runtime & Shell serving contract) ─
export {
  Context,
  ContextDisposedError,
  createContext,
  CommittedView,
  serviceKey,
  mount,
  Loader,
} from "@umwelten/substrate";
export type {
  Dispose,
  EffectCallback,
  Inverse,
  Declaration,
  DeclarationOptions,
  Realm,
  ServiceKey,
  ComponentSpec,
  Fiber,
  Entry,
  EntryStatus,
  ImportModule,
} from "@umwelten/substrate";
export {
  listShellComponents,
  registerShellResources,
  resolveShellRequest,
  createShellHandler,
} from "@umwelten/substrate/serve";
export type {
  BuiltInComponentRef,
  ShellManifestEntry,
  ShellServeOptions,
  ShellResponse,
  TranspileFn,
} from "@umwelten/substrate/serve";

// ── @umwelten/protocols (OAuth 2.1 mcp-serve + MCP SDK 2.x client + Skills + A2A 1.0)
export {
  createMcpServer,
  createMcpServeMount,
  NeonStore,
  MemoryStore,
  getPublicBaseUrl,
  hashToken,
  RemoteMcpClient,
  McpClient,
  StdioClientTransport,
  StreamableHTTPClientTransport,
  McpSkillHost,
  FileSkillApprovalStore,
  MemorySkillApprovalStore,
  SkillsClient,
  loadSkills,
  a2aSkillsForServedMcpSkills,
  discoverAgentEndpoint,
  createDurableA2A,
  createA2ATools,
  DurableA2A,
  createA2AToMcpBridge,
  fetchA2AViewArtifacts,
} from "@umwelten/protocols";
export type {
  McpHttpServer,
  UpstreamOAuthProvider,
  UpstreamTokens,
  McpToolRegistrar,
  McpServeConfig,
  McpServeStore,
  RemoteMcpClientOptions,
  RemoteMcpExecutableTool,
  McpSkillRecord,
  McpSkillRef,
  SkillApprovalStore,
  EndpointCard,
  A2AHeadersInit,
  A2AViewArtifact,
  FetchA2AViewArtifactsOptions,
  A2AToMcpBridgeOptions,
  A2AToMcpBridge,
} from "@umwelten/protocols";

// ── @umwelten/evaluation (EvalSuite, PairwiseRanker, Jev Judgments) ─────
export {
  EvalSuite,
  runFullEval,
  makeLanguageSuite,
  makeToolCallingSuite,
  calculatorTool,
  statisticsTool,
  PairwiseRanker,
  expectedScore,
  updateElo,
  buildStandings,
  allPairs,
  swissPairs,
  evaluationResultsToRankingEntries,
  createJevBackend,
  createLlmJudgmentBackend,
  brierScore,
  rankedProbabilityScore,
  reliabilityBins,
  selectiveRisk,
  runPilot,
  summarizePilot,
  loadSuite,
  findLatestRunDir,
  loadDimension,
  buildSuiteReport,
  buildNarrativeReport,
  Reporter,
} from "@umwelten/evaluation";
export type {
  EvalSuiteConfig,
  EvalTask,
  VerifyTask,
  JudgeTask,
  VerifyResult,
  TaskResultRecord,
  FullEvalOptions,
  FullEvalResult,
  RankingEntry,
  PairwiseResult,
  RankedModel,
  RankingOutput,
  PairwiseRankerConfig,
  JevOptions,
  JudgmentRequest,
  JudgmentResult,
  JudgmentBackend,
  EvalDimension,
  ModelScorecard,
  SuiteResult,
  Report,
} from "@umwelten/evaluation";
