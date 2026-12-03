export {
  HabitatManifestSchema,
  HabitatAppConfigSchema,
  HabitatShellConfigSchema,
  McpEndpointConfigSchema,
  loadHabitatManifest,
  type HabitatManifest,
  type ResolvedHabitatManifest,
} from "./manifest.js";

export {
  isBwrapAvailable,
  buildSandboxEnv,
  buildBwrapArgs,
  buildSandboxShellArgs,
  createSandboxedShellScript,
  type SandboxOptions,
  type SandboxShellArgs,
} from "./sandbox.js";

export {
  LENSES,
  LENS_INSTRUCTIONS,
  createBeatLens,
  type BeatLens,
  type BeatView,
  type LensId,
  type LensQa,
  type RunningTurn,
} from "./beats.js";

export {
  DEFAULT_SHELL_COMPONENTS,
  serveHabitat,
  type ConnectedEndpoint,
  type ServeHabitatOptions,
  type RunningHabitatServer,
} from "./server.js";
