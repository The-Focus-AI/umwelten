/**
 * Turns incremental Markdown LLM deltas into speakable clauses while summarizing
 * fenced code blocks so TTS does not read raw syntax aloud.
 */
export class SpeakabilityChunker {
  private buffer = "";
  private inCodeBlock = false;
  private codeChars = 0;
  private emittedCodeNotice = false;

  reset(): void {
    this.buffer = "";
    this.inCodeBlock = false;
    this.codeChars = 0;
    this.emittedCodeNotice = false;
  }

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    return this.drain(false);
  }

  flush(): string[] {
    return this.drain(true);
  }

  private cleanMarkdown(raw: string): string {
    return raw
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  private drain(finalFlush: boolean): string[] {
    const clauses: string[] = [];

    while (this.buffer.length > 0) {
      if (this.inCodeBlock) {
        const closeIdx = this.buffer.indexOf("```");
        if (closeIdx === -1) {
          const trailingTicks =
            !finalFlush && this.buffer.endsWith("``")
              ? 2
              : !finalFlush && this.buffer.endsWith("`")
                ? 1
                : 0;
          this.codeChars += this.buffer.length - trailingTicks;
          this.buffer = trailingTicks > 0 ? this.buffer.slice(-trailingTicks) : "";
          if (!this.emittedCodeNotice && this.codeChars > 0) {
            this.emittedCodeNotice = true;
            clauses.push("I included a code block; check the chat panel.");
          }
          break;
        }
        this.codeChars += closeIdx;
        this.buffer = this.buffer.slice(closeIdx + 3);
        this.inCodeBlock = false;
        if (!this.emittedCodeNotice) {
          clauses.push("I included a code block; check the chat panel.");
        }
        this.emittedCodeNotice = false;
        this.codeChars = 0;
        continue;
      }

      const fenceIdx = this.buffer.indexOf("```");
      if (fenceIdx !== -1) {
        const before = this.buffer.slice(0, fenceIdx);
        this.buffer = this.buffer.slice(fenceIdx + 3);
        this.inCodeBlock = true;
        this.codeChars = 0;
        this.emittedCodeNotice = false;
        const cleaned = this.cleanMarkdown(before);
        if (cleaned) clauses.push(cleaned);
        continue;
      }

      if (!finalFlush && (this.buffer.endsWith("``") || this.buffer.endsWith("`"))) {
        break;
      }

      // Split on sentence boundaries, semicolons, or newlines
      const match = /([.!?]+(?:\s+|$)|;\s+|\n+)/.exec(this.buffer);
      if (match && match.index !== undefined) {
        const end = match.index + match[0].length;
        const head = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end);
        const cleaned = this.cleanMarkdown(head);
        if (cleaned) clauses.push(cleaned);
        continue;
      }

      if (!finalFlush && this.buffer.length >= 140) {
        const cut = this.buffer.lastIndexOf(" ", 120);
        const splitAt = cut > 40 ? cut + 1 : 120;
        const head = this.buffer.slice(0, splitAt);
        this.buffer = this.buffer.slice(splitAt);
        const cleaned = this.cleanMarkdown(head);
        if (cleaned) clauses.push(cleaned);
        continue;
      }

      if (finalFlush) {
        const cleaned = this.cleanMarkdown(this.buffer);
        this.buffer = "";
        if (cleaned) clauses.push(cleaned);
      }
      break;
    }

    return clauses;
  }
}

/**
 * Synthesize 16-bit signed LE mono PCM sine wave bytes with short fade envelope
 * so offline smoke tests and mock browser playback produce clean audible tones.
 */
export function makePcmTone(
  freqHz: number,
  durationMs: number,
  sampleRate = 24000,
  amplitude = 0.18,
): Buffer {
  const sampleCount = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const buf = Buffer.allocUnsafe(sampleCount * 2);
  const fadeSamples = Math.min(
    Math.floor(sampleRate * 0.01),
    Math.floor(sampleCount / 4),
  );
  for (let i = 0; i < sampleCount; i++) {
    let env = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) env = i / fadeSamples;
      else if (i > sampleCount - fadeSamples) env = (sampleCount - i) / fadeSamples;
    }
    const sample =
      Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude * env;
    const int16 = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    buf.writeInt16LE(int16, i * 2);
  }
  return buf;
}

function normalizeTranscriptWord(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/**
 * `gemini-3.5-transcribe-live` sends cumulative transcripts across turns in a single
 * WebSocket session. Extract only the newly spoken suffix after `previousFull`, even
 * when `smart` mode adjusts punctuation or whitespace on earlier words.
 */
export function extractNewTranscriptTurn(
  previousFull: string,
  currentFull: string,
): string {
  const prev = previousFull.trim();
  const curr = currentFull.trim();
  if (!curr) return "";
  if (!prev) return curr;
  if (curr.startsWith(prev)) {
    return curr.slice(prev.length).trimStart();
  }

  const prevWords = prev
    .split(/\s+/)
    .map(normalizeTranscriptWord)
    .filter(Boolean);
  const currTokens = [...curr.matchAll(/\S+/g)].map((m) => ({
    norm: normalizeTranscriptWord(m[0]),
    end: (m.index ?? 0) + m[0].length,
  }));

  if (prevWords.length === 0) return curr;
  // Require the opening words to match so a genuine buffer reset is never sliced.
  const anchorLen = Math.min(2, prevWords.length, currTokens.length);
  for (let i = 0; i < anchorLen; i++) {
    if (prevWords[i] !== currTokens[i]?.norm) return curr;
  }

  let matched = 0;
  let lastEnd = 0;
  for (let i = 0; i < currTokens.length && matched < prevWords.length; i++) {
    if (currTokens[i]!.norm === prevWords[matched]) {
      matched += 1;
      lastEnd = currTokens[i]!.end;
    } else if (i > matched + 2) {
      break;
    }
  }
  if (matched >= Math.max(1, Math.floor(prevWords.length * 0.7))) {
    return curr.slice(lastEnd).trimStart();
  }
  return curr;
}
