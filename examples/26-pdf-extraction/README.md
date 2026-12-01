---
title: PDF extraction through Mycel and the egress proxy
track: run-models
status: built
tests: The same PDFs go to models through Mycel and to web extractors through the egress proxy, with no vendor key in the lab, and every extractor is scored by recall of the same answer-key facts.
needs: [chat]
run: pnpm exec tsx examples/26-pdf-extraction/run.ts --live
smoke: pnpm exec tsx examples/26-pdf-extraction/run.ts --smoke
---

# PDF extraction through Mycel and the egress proxy

Which extractor gets the facts out of a PDF? This lab sends the same three PDFs to every extractor and counts how many of the facts in `cases.ts` each one's output states. It runs two kinds of extractor:

- **Models** get the PDF bytes as an OpenAI `file` content part on Mycel's `/v1/chat/completions`.
- **Web extractors** get the PDF's public URL at their real API host, with no key. These are Firecrawl `/v2/scrape`, Exa `/contents` and Parallel `/v1/extract`. The [Lab 05](../05-zero-key-agents/) egress proxy adds the keys.

The lab process holds no vendor key and refuses to start with one in its environment (D-28).

```sh
pnpm exec tsx examples/26-pdf-extraction/run.ts --smoke    # offline: fake Mycel and fake vendors, 5 checks
pnpm exec tsx examples/26-pdf-extraction/run.ts --live     # Gemini 4 Hydrogen and Claude Haiku 5.5 through Mycel
pnpm exec tsx examples/26-pdf-extraction/run.ts --live --models z-ai/glm-5.3-flash,moonshotai/kimi-k3.1-pro
pnpm exec tsx examples/26-pdf-extraction/run.ts --live --models deepseek/deepseek-v4.1-flash --pdf-engine mistral-ocr
```

`--live` needs `MYCEL_API_KEY`. `MYCEL_URL` defaults to https://mycel.thefocus.ai and `MYCEL_END_USER` to `lab-26`. Results go to `--out`, which defaults to `output/pdf-extraction/results.json`.

### Adding the web extractors

Start the Lab 05 proxy with the vendor keys in *its* environment, not this one. Then point this lab at it:

```sh
HTTPS_PROXY=http://lab26:<token>@127.0.0.1:7453 NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=<proxy-ca.pem> \
  pnpm exec tsx examples/26-pdf-extraction/run.ts --live
```

Web extractors fetch the PDF themselves, so it must be public. `--pdf-base-url` defaults to the fixtures on GitHub `main`.

## The PDF engine

Mycel's upstream parses a PDF before the model sees it unless the request says otherwise. A text-only model then "reads" a scanned receipt through the upstream's OCR. So the lab pins OpenRouter's `file-parser` plugin, which Mycel passes through, with `--pdf-engine`:

- `native` (the default): the model reads the PDF itself.
- `pdf-text` or `mistral-ocr`: the upstream parses it first.
- `auto`: the upstream decides.

## The fixtures

`fixtures/` holds each PDF next to the HTML it was printed from, made with `google-chrome --headless --print-to-pdf`. There are 19 facts in all:

| PDF | What makes it hard | Facts |
| --- | --- | --- |
| `invoice.pdf` | A text PDF with a line-item table. | 6 |
| `receipt.pdf` | A scan: a noisy, rotated JPEG with no text layer. | 6 |
| `report.pdf` | Two pages, with a table on page 2 and a footnote. | 7 |

To rebuild the scan, take a screenshot of `receipt.html`, then add noise with `magick … -rotate 1.2 +noise Gaussian`. Print a page holding only that image with Chrome. ImageMagick's own PDF output came out blank to the models.

Matching ignores case, whitespace, commas, currency signs and Markdown punctuation. A table-row fact such as "Valley 1.41M 4" therefore matches a Markdown row, but only when its cells come out in order.

## Checks

| Check | What it proves |
| --- | --- |
| `recall-matches-hand-count` | A hand-written transcription scores the 5 of 6 facts counted by hand, and swapping two cells loses the row fact. |
| `pdf-reaches-mycel` | Each of the 6 Mycel requests carries the fixture's exact bytes as a `file` part, an end user, and engine `native`. |
| `no-vendor-key-sent` | 9 vendor requests reach the real paths with no `authorization` or `x-api-key` header, and each names the fixture URL. |
| `ranks-by-recall` | Rows sort by mean recall, and the mean matches a hand-computed value of (1 + 1 + 6/7) / 3. A failing vendor's errors are kept on each cell. |
| `refuses-vendor-keys` | An environment holding `EXA_API_KEY` is refused, and `MYCEL_API_KEY` is allowed. |

## Break it

In `mycelExtractor` in `run.ts`, replace the `file` part with a text note naming the PDF. `pdf-reaches-mycel` fails at 0/6, `ranks-by-recall` fails, and the smoke exits 1.

## Files

- `run.ts`: the extractors, the scoring and the smoke.
- `cases.ts`: the answer key and the matcher.
- `fixtures/`: the PDFs and their HTML sources.
- `PROMPT.md`: the prompt to rebuild this lab.
- `FINDINGS.md`: what we learned.
