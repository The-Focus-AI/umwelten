import { readFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { z } from "zod";
import type { AgentConfig } from "../types.js";

const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

const AgentIdentityScopeSchema = z.object({
  env: z.array(z.string()).optional(),
});

const AgentEntrySchema = z.object({
  id: z.string(),
  name: z.string().optional(),
  kind: z.string().optional(),
  mode: z.enum(["read", "write"]).optional(),
  gitRemote: z.string().optional(),
  gitBranch: z.string().optional(),
  secrets: z.array(z.string()).optional(),
  identity: z
    .object({
      scopes: z.array(AgentIdentityScopeSchema).optional(),
    })
    .optional(),
});

export const McpEndpointConfigSchema = z.union([
  z.string().min(1),
  z.object({
    label: z.string().optional(),
    url: z.string().min(1),
    headers: z.record(z.string(), z.string()).optional(),
  }),
]);

export const AgentAppConfigSchema = z.union([
  z.string().min(1),
  z.object({
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    port: z.number().int().positive().optional(),
    cwd: z.string().optional(),
    healthPath: z.string().optional(),
  }),
]);

export const AgentShellConfigSchema = z.object({
  components: z.array(z.string()).optional(),
  customDir: z.string().optional(),
});

/**
 * Zod schema for `agent.json` (or custom manifest files), compatible with `AgentConfig`.
 */
export const AgentManifestSchema = z
  .object({
    $schema: z.string().optional(),
    id: z
      .string()
      .regex(AGENT_ID_RE, "Agent id must match /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/")
      .optional(),
    name: z.string().optional(),
    description: z.string().optional(),
    model: z
      .union([
        z.string().min(1),
        z.object({
          provider: z.string().min(1),
          modelId: z.string().min(1),
        }),
      ])
      .optional(),
    instructions: z.string().optional(),
    skills: z.union([z.string(), z.array(z.string())]).optional(),
    readOnly: z.array(z.string()).optional(),
    keys: z.array(z.string()).optional(),
    mcp: z.array(McpEndpointConfigSchema).optional(),
    shell: AgentShellConfigSchema.optional(),
    app: AgentAppConfigSchema.optional(),
    autostart: z.boolean().optional(),
    // AgentConfig compatibility fields
    defaultProvider: z.string().optional(),
    defaultModel: z.string().optional(),
    projectDir: z.string().optional(),
    gitUrl: z.string().optional(),
    gitBranch: z.string().optional(),
    agents: z.array(AgentEntrySchema).optional(),
    skillsFromGit: z.array(z.string()).optional(),
  })
  .passthrough();

export type AgentManifest = z.infer<typeof AgentManifestSchema> & AgentConfig;

export interface ResolvedAgentManifest extends AgentManifest {
  id: string;
  rootDir: string;
  manifestPath: string;
  resolvedInstructions?: string;
  readOnlyPaths: string[];
  skillsDirs: string[];
  shellCustomDir?: string;
}

function sanitizeAgentId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  const sliced = cleaned.slice(0, 128);
  return AGENT_ID_RE.test(sliced) ? sliced : "agent";
}

function isWithinDir(target: string, rootDir: string): boolean {
  return target === rootDir || target.startsWith(`${rootDir}${sep}`);
}

/**
 * Load and validate `agent.json` (or `options.manifestFile`) from a workspace
 * directory (or a direct `.json` manifest path), resolving `.md` instruction
 * paths and workspace-relative `readOnly`, `skills`, and `shell.customDir` paths.
 */
export async function loadAgentManifest(
  dirOrManifestPath: string,
  options?: { manifestFile?: string } | string,
): Promise<ResolvedAgentManifest> {
  const manifestFile =
    typeof options === "string"
      ? options
      : (options?.manifestFile ?? "agent.json");
  const resolvedInput = resolve(dirOrManifestPath);
  const manifestPath = resolvedInput.endsWith(".json")
    ? resolvedInput
    : join(resolvedInput, manifestFile);
  const rootDir = resolvedInput.endsWith(".json")
    ? dirname(resolvedInput)
    : resolvedInput;

  const rawText = await readFile(manifestPath, "utf8");
  const parsedJson = JSON.parse(rawText) as unknown;
  const parsed = AgentManifestSchema.parse(parsedJson) as AgentManifest;

  let resolvedInstructions = parsed.instructions;
  if (
    typeof parsed.instructions === "string" &&
    !parsed.instructions.includes("\n") &&
    /\.md$/i.test(parsed.instructions.trim())
  ) {
    const instrPath = resolve(rootDir, parsed.instructions.trim());
    if (!isWithinDir(instrPath, rootDir)) {
      throw new Error(
        `Instructions path "${parsed.instructions}" escapes workspace root "${rootDir}"`,
      );
    }
    resolvedInstructions = await readFile(instrPath, "utf8");
  }

  const readOnlyPaths = (parsed.readOnly ?? []).map((p) => resolve(rootDir, p));
  const rawSkills =
    typeof parsed.skills === "string"
      ? [parsed.skills]
      : Array.isArray(parsed.skills)
        ? parsed.skills
        : [];
  const skillsDirs = rawSkills.map((p) => resolve(rootDir, p));
  const shellCustomDir = parsed.shell?.customDir
    ? resolve(rootDir, parsed.shell.customDir)
    : undefined;

  return {
    ...parsed,
    id: parsed.id ?? sanitizeAgentId(basename(rootDir)),
    rootDir,
    manifestPath,
    resolvedInstructions,
    readOnlyPaths,
    skillsDirs,
    shellCustomDir,
  };
}
