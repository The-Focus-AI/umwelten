# What we learned

## The answer so far

Models only, from the 2026-12-01 live run with `--pdf-engine native` (each model reads the PDF itself):

| Model (through Mycel) | invoice | receipt (scan) | report | mean | time per PDF |
| --- | --- | --- | --- | --- | --- |
| anthropic/claude-haiku-5.5 | 100% | 100% | 100% | 100% | 1.8–2.3 s |
| google/gemini-4-hydrogen | 100% | 100% | 100% | 100% | 4.4–11.0 s |
| moonshotai/kimi-k3.1-pro | 100% | 100% | 100% | 100% | 12.6–48.5 s |
| z-ai/glm-5.3-flash | 100% | 100% | 100% | 100% | 4.4–6.6 s |
| deepseek/deepseek-v4.1-flash | 0% | 0% | 0% | 0% | 3.4–6.8 s |

Every PDF-capable model got all 19 facts, so these fixtures separate models that can read a PDF from ones that can't, but they don't rank the models that can. Harder fixtures are the next step: multi-column layouts, rotated tables, handwriting, and long documents where a fact sits on page 30.

## Findings

- **The upstream reads PDFs for the model unless told not to.** Without a pinned engine, DeepSeek V4.1 Flash, a text-only model, got 100% on the scanned receipt. Pinning `native` dropped it to 0%: it answered in 55–196 characters that it saw no document. With `pdf-text`, neither DeepSeek nor Haiku could read the scan, which has no text layer. An unpinned run therefore scores the upstream's parser, not the model.
- **Mycel passes `plugins` through.** OpenRouter's `file-parser` plugin reached the upstream unchanged, as Lab 22 found for other unadvertised parameters. This depends on Mycel's current supplier being OpenRouter, and a different supplier may ignore it.
- **The catalog can't find PDF readers.** Hydrogen and Haiku are listed as `chat` only, with no capability for file or PDF input, so `--live` names its models instead of filtering the catalog the way Lab 20 does.
- **Haiku was the cheapest and fastest here.** The first invoice probe cost $0.00028 on Haiku and $0.0024 on Hydrogen, and Hydrogen spent about 100 reasoning tokens on it.
- **ImageMagick wrote a scan PDF that models saw as blank.** The orb has no Ghostscript, and the PDF `magick` produced came back as "The PDF page appears to be blank" from Haiku. Printing a page that holds only the scan image with Chrome fixed it.
- **Mycel needs `x-mycel-end-user`.** A chat request with only the bearer token gets `401 unauthorized`.

## Not tested yet

- **Firecrawl, Exa and Parallel.** No vendor keys exist in this orb, and the Lab 05 proxy is not deployed anywhere, so the web extractors have only run against the smoke's fakes. They also need the fixtures to be public. The default URL points at GitHub `main`, so they can't run until this lab is merged.
- **Perplexity and Clairic** (named in D-33) are not wired. Perplexity is a model, not a page extractor, so it belongs on Mycel's catalog rather than the proxy. Clairic's API isn't known here yet.
- **Router parsers as extractors.** `--pdf-engine mistral-ocr` or `pdf-text` runs them, but they weren't compared in a full live run.
- **Cost per PDF.** Usage comes back on every response, but the lab doesn't record it yet.

## Smoke run

```text
  PASS  recall-matches-hand-count: transcript finds 5/6, misses [VAT line]; with two cells swapped, misses [wrench row, VAT line]
  PASS  pdf-reaches-mycel: 6/6 Mycel requests carried the fixture's exact bytes as a file part, an end user and engine "native"
  PASS  no-vendor-key-sent: 9 vendor requests, 0 with an authorization or x-api-key header; each names a fixture URL
  PASS  ranks-by-recall: order fake/full,firecrawl,fake/no-footnote,exa,parallel; no-footnote mean 0.9524 (expected 0.9524); parallel errors kept per cell
  PASS  refuses-vendor-keys: an env with EXA_API_KEY and MYCEL_API_KEY is refused for [EXA_API_KEY]
```
