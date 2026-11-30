# Prompt

```text
Create a CLI runner using @umwelten/evaluation's judgment module that validates a 60-case synthetic dataset across support, evidence, and completion families, calls native Jev only through Mycel's decisions endpoint (MYCEL_API_KEY plus X-Mycel-End-User; no vendor keys) and runs an LLM baseline through Mycel chat via createLlmJudgmentBackend, tests option-order invariance (--reverse-options), and writes class-summed Brier score, Ranked Probability Score (RPS), ECE reliability bins, and selective-risk coverage to summary.json.
```
