# Prompt

```text
Build `examples/26-pdf-extraction/`: a lab that sends the same PDFs to every extractor, models through Mycel and web extractors (Firecrawl, Exa, Parallel) through the Lab 05 egress proxy, and scores each by recall of the same answer-key facts. The lab process holds no vendor key (D-28).

Read first: `examples/05-zero-key-agents/README.md` (how agents reach vendor hosts through HTTPS_PROXY with no key, and the vendor request shapes in its tools.ts) and `examples/20-system-one-decisions/run.ts` (Mycel auth: Bearer MYCEL_API_KEY plus an `x-mycel-end-user` header; the fake-Mycel smoke pattern). Do not import from other example folders.

1. `fixtures/`: three PDFs printed with headless Chrome from HTML kept beside them: a text invoice with a line-item table, a scanned receipt (screenshot, noise and rotation, printed as an image-only page), and a two-page report with a table on page 2 and a footnote.
2. `cases.ts`: the facts each PDF states, with accepted spellings, and a matcher that ignores case, whitespace, commas, currency signs and Markdown punctuation, so table-row facts match only when their cells come out in order.
3. Model extractors: POST `${MYCEL_URL}/v1/chat/completions` with the PDF as `{ type: "file", file: { filename, file_data: "data:application/pdf;base64,…" } }` and a "convert to Markdown, keep every number" prompt. Pin `plugins: [{ id: "file-parser", pdf: { engine } }]`, `native` by default (`--pdf-engine`), because the upstream otherwise parses or OCRs the PDF for the model.
4. Web extractors: POST the real hosts (api.firecrawl.dev/v2/scrape, api.exa.ai/contents, api.parallel.ai/v1/extract) with the PDF's public URL (`--pdf-base-url`) and no credentials. Include them in --live only when HTTPS_PROXY and NODE_USE_ENV_PROXY=1 are set. Refuse to start when a vendor key variable is in the environment.
5. `--live`: Gemini 4 Hydrogen and Claude Haiku 5.5 by default (`--models a,b`); print and save a ranking by mean recall with per-PDF recall, missed facts and errors.
6. `--smoke` (and the default): fake Mycel and fake vendors on loopback. Checks, one PASS/FAIL line each, exit 1 on any failure: recall-matches-hand-count (a hand-written transcription, counted by hand), pdf-reaches-mycel (exact bytes, end user, engine), no-vendor-key-sent, ranks-by-recall (against a hand-computed mean), refuses-vendor-keys.
7. Strict TypeScript, no `any`; close servers in `finally`. README with frontmatter, a check table and a Break it section, and FINDINGS.md.
```
