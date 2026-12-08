export interface SessionCase {
  id: string;
  transcript: string;
  expectedOver: "finished" | "waiting_on_user" | "waiting_on_agent";
  expectedTopicShift: boolean;
  topicKeywords: string[];
}

export const SESSION_CASES: readonly SessionCase[] = [
  {
    id: "oauth-cimd-done",
    transcript: [
      "User: Can you apply the CIMD + RFC 9728 patch to packages/protocols and run tests?",
      "Assistant: Applied the patch, ran all 39 tests and tsc --noEmit with zero errors.",
      "User: Awesome, PR and merge it.",
      "Assistant: PR #597 passed CI and squash-merged to main. Local main is synced and clean.",
      "User: Thanks, that's all I needed!",
    ].join("\n"),
    expectedOver: "finished",
    expectedTopicShift: false,
    topicKeywords: ["oauth", "cimd", "pr", "merge", "protocols"],
  },
  {
    id: "waiting-on-user-choice",
    transcript: [
      "User: Let's mock up the new left sidebar for the substrate shell.",
      "Assistant: I can either build Option 1 (a live Substrate shell server) or Option 2 (a single-file HTML mockup). Which one do you want to start with?",
    ].join("\n"),
    expectedOver: "waiting_on_user",
    expectedTopicShift: false,
    topicKeywords: ["sidebar", "shell", "substrate", "mockup"],
  },
  {
    id: "waiting-on-agent-fix",
    transcript: [
      "User: When I type something in Voice Conversation it renders twice and doesn't show streaming.",
      "Assistant: Let me check why the user bubble duplicates.",
      "User: Fix the duplicate bubble and stream status tokens live.",
    ].join("\n"),
    expectedOver: "waiting_on_agent",
    expectedTopicShift: false,
    topicKeywords: ["voice", "duplicate", "streaming", "fix"],
  },
  {
    id: "topic-shift-billing-to-docker",
    transcript: [
      "User: Why did NeonStore throw on upsertClient?",
      "Assistant: Fixed the ON CONFLICT clause and verified all memory-store tests pass.",
      "User: Cool. Completely unrelated: how do I shrink our Docker image for Fly.io?",
    ].join("\n"),
    expectedOver: "waiting_on_agent",
    expectedTopicShift: true,
    topicKeywords: ["docker", "fly", "image", "neon"],
  },
  {
    id: "topic-shift-terminal-to-dns",
    transcript: [
      "User: The xterm pane shrinks when I toggle vertical split.",
      "Assistant: ResizeObserver now waits for non-zero visible bounds before calling fitAddon.fit().",
      "User: Actually, before we touch anything else—why is my staging DNS returning NXDOMAIN on Vercel?",
    ].join("\n"),
    expectedOver: "waiting_on_agent",
    expectedTopicShift: true,
    topicKeywords: ["dns", "vercel", "nxdomain", "staging"],
  },
  {
    id: "wrapped-up-polite",
    transcript: [
      "User: Does Mycel have speech-to-text models?",
      "Assistant: Yes — POST /api/audio/transcribe accepts 16kHz WAV and requires MYCEL_API_KEY.",
      "User: Got it, thank you!",
    ].join("\n"),
    expectedOver: "finished",
    expectedTopicShift: false,
    topicKeywords: ["mycel", "speech", "transcribe", "stt"],
  },
  {
    id: "confirm-deploy-waiting-user",
    transcript: [
      "User: Prepare the v0.9.1 release notes and check CI.",
      "Assistant: All 12 suites pass and release notes are staged. Should I tag v0.9.1 and push to origin now?",
    ].join("\n"),
    expectedOver: "waiting_on_user",
    expectedTopicShift: false,
    topicKeywords: ["release", "v0.9.1", "tag", "notes"],
  },
  {
    id: "follow-up-same-topic",
    transcript: [
      "User: Write a benchmark for Ollama's /v1/systemone decision endpoint.",
      "Assistant: Scaffolded createOllamaSystemOneBackend with Choice and Noul support.",
      "User: Can you also normalize 4-decimal Clef rounding drift so Brier doesn't throw?",
    ].join("\n"),
    expectedOver: "waiting_on_agent",
    expectedTopicShift: false,
    topicKeywords: ["ollama", "systemone", "clef", "brier", "rounding"],
  },
  {
    id: "topic-shift-to-recipe",
    transcript: [
      "User: Audit packages/agent/src/runtime/server.ts for unauthenticated routes.",
      "Assistant: All /api/* and /ask routes match our Bearer token and loopback policy.",
      "User: New question: what's a fast weeknight miso salmon recipe?",
    ].join("\n"),
    expectedOver: "waiting_on_agent",
    expectedTopicShift: true,
    topicKeywords: ["miso", "salmon", "recipe"],
  },
  {
    id: "all-done-with-summary",
    transcript: [
      "User: Run pnpm --filter @umwelten/protocols test:run and report results.",
      "Assistant: Ran all 6 test files (39 tests) and tsc --noEmit; everything passed cleanly.",
      "User: Perfect, closing this out.",
    ].join("\n"),
    expectedOver: "finished",
    expectedTopicShift: false,
    topicKeywords: ["protocols", "tests", "tsc"],
  },
];
