/**
 * Suite Result Loader
 *
 * Reads evaluation results from disk, extracts scores using
 * dimension-specific extractors, and normalizes to percentages.
 * Preserves full raw data for detailed reporting.
 */

import fs from 'fs';
import path from 'path';
import type { EvalDimension, DimensionScore, ModelScorecard, SuiteResult, SuiteRunInfo, TaskResult } from './types.js';

/**
 * Find the latest (highest-numbered) run directory for an evaluation.
 */
export function findLatestRunDir(
  evalName: string,
  baseDir?: string
): { runDir: string; runNumber: number } | null {
  const evalDir = path.join(
    baseDir || process.env.UMWELTEN_EVAL_DIR || path.join(process.cwd(), 'output', 'evaluations'),
    evalName,
    'runs'
  );

  if (!fs.existsSync(evalDir)) return null;

  const entries = fs.readdirSync(evalDir)
    .filter(d => fs.statSync(path.join(evalDir, d)).isDirectory())
    .map(d => parseInt(d, 10))
    .filter(n => !isNaN(n))
    .sort((a, b) => b - a); // descending

  if (entries.length === 0) return null;

  const runNumber = entries[0];
  return {
    runDir: path.join(evalDir, String(runNumber).padStart(3, '0')),
    runNumber,
  };
}

/**
 * Load all task-level results for a dimension from a run directory.
 * Returns both aggregated DimensionScores and raw TaskResults.
 */
export function loadDimension(
  dimension: EvalDimension,
  runDir: string
): { scores: Map<string, DimensionScore>; taskResults: TaskResult[] } {
  const scores = new Map<string, DimensionScore>();
  const taskResults: TaskResult[] = [];

  if (!fs.existsSync(runDir)) return { scores, taskResults };

  // Each subdirectory is a task/puzzle/question
  const taskDirs = fs.readdirSync(runDir)
    .filter(d => fs.statSync(path.join(runDir, d)).isDirectory());

  for (const taskDir of taskDirs) {
    const resultsPath = dimension.hasResultsSubdir
      ? path.join(runDir, taskDir, 'results')
      : path.join(runDir, taskDir);

    if (!fs.existsSync(resultsPath)) continue;

    const jsonFiles = fs.readdirSync(resultsPath)
      .filter(f => f.endsWith('.json') && !f.endsWith('.transcript.json'));

    for (const file of jsonFiles) {
      const modelKey = file.replace('.json', '');

      try {
        const data = JSON.parse(
          fs.readFileSync(path.join(resultsPath, file), 'utf8')
        );

        if (dimension.includeTask && !dimension.includeTask(taskDir, data)) {
          continue;
        }

        const score = dimension.extractScore(data);
        const cost = data.cost || 0;
        const durationMs = data.durationMs || 0;
        const perTaskMax =
          dimension.perTaskMaxScore !== undefined
            ? dimension.perTaskMaxScore
            : null;

        // Preserve full raw result
        taskResults.push({
          taskId: taskDir,
          modelKey,
          score,
          cost,
          durationMs,
          raw: data,
        });

        const existing = scores.get(modelKey);
        if (existing) {
          existing.rawScore += score;
          existing.totalCost += cost;
          existing.totalDurationMs += durationMs;
          existing.taskCount += 1;
          if (perTaskMax !== null) {
            existing.maxScore += perTaskMax;
          }
        } else {
          scores.set(modelKey, {
            rawScore: score,
            maxScore:
              perTaskMax !== null ? perTaskMax : dimension.maxScore,
            pct: 0, // calculated after all tasks
            totalCost: cost,
            totalDurationMs: durationMs,
            taskCount: 1,
            errorCount: 0,
          });
        }
      } catch {
        // Count errors but continue
        const existing = scores.get(modelKey);
        const perTaskMax =
          dimension.perTaskMaxScore !== undefined
            ? dimension.perTaskMaxScore
            : null;
        if (existing) {
          existing.errorCount += 1;
        } else {
          scores.set(modelKey, {
            rawScore: 0,
            maxScore:
              perTaskMax !== null ? perTaskMax : dimension.maxScore,
            pct: 0,
            totalCost: 0,
            totalDurationMs: 0,
            taskCount: 0,
            errorCount: 1,
          });
        }
      }
    }
  }

  // Calculate percentages
  for (const ds of scores.values()) {
    ds.pct = ds.maxScore > 0 ? (ds.rawScore / ds.maxScore) * 100 : 0;
  }

  return { scores, taskResults };
}

/**
 * Extract provider from a model key like "gemini-3-flash-preview-google"
 * or "anthropic-claude-haiku-4.5-openrouter".
 */
function parseModelKey(modelKey: string): { model: string; provider: string } {
  const stripped = modelKey.replace(
    /-effort-(off|none|minimal|low|medium|high|xhigh|max)$/,
    '',
  );
  // Keep longer/more specific provider suffixes before their base providers.
  const providers = [
    'llamaswap-nothink',
    'llamabarn-nothink',
    'mlx-nothink',
    'github-models',
    'openrouter',
    'deepinfra',
    'togetherai',
    'llamaswap',
    'llamabarn',
    'anthropic',
    'local-lab',
    'lmstudio',
    'cerebras',
    'minimax',
    'openai',
    'google',
    'ollama',
    'mycel',
    'local',
    'groq',
    'mlx',
    'xai',
  ];
  for (const p of providers) {
    if (stripped.endsWith(`-${p}`)) {
      return {
        model: stripped.slice(0, -(p.length + 1)),
        provider: p,
      };
    }
  }
  return { model: stripped, provider: 'unknown' };
}

/**
 * Load a full suite of evaluations and combine into scorecards.
 */
export function loadSuite(
  dimensions: EvalDimension[],
  options?: { baseDir?: string }
): SuiteResult {
  const baseDir = options?.baseDir;
  const runInfo: SuiteRunInfo[] = [];
  const allTaskResults = new Map<string, TaskResult[]>();

  // dimensionName → Map<modelKey, DimensionScore>
  const allDimensionScores = new Map<string, Map<string, DimensionScore>>();

  for (const dim of dimensions) {
    let runResult: { runDir: string; runNumber: number } | null;

    if (dim.runNumber !== undefined) {
      const runDir = path.join(
        baseDir || process.env.UMWELTEN_EVAL_DIR || path.join(process.cwd(), 'output', 'evaluations'),
        dim.evalName,
        'runs',
        String(dim.runNumber).padStart(3, '0')
      );
      runResult = fs.existsSync(runDir) ? { runDir, runNumber: dim.runNumber } : null;
    } else {
      runResult = findLatestRunDir(dim.evalName, baseDir);
    }

    if (!runResult) {
      console.warn(`⚠️  No runs found for ${dim.evalName}, skipping`);
      continue;
    }

    const dimKey = dim.id ?? dim.evalName;
    const { scores, taskResults } = loadDimension(dim, runResult.runDir);
    allDimensionScores.set(dimKey, scores);
    allTaskResults.set(dimKey, taskResults);

    // Count unique tasks by looking at subdirs
    const taskCount = fs.readdirSync(runResult.runDir)
      .filter(d => fs.statSync(path.join(runResult.runDir, d)).isDirectory())
      .length;

    runInfo.push({
      evalName: dimKey,
      label: dim.label,
      runDir: runResult.runDir,
      runNumber: runResult.runNumber,
      modelCount: scores.size,
      taskCount,
    });
  }

  // Collect all model keys across all dimensions
  const allModelKeys = new Set<string>();
  for (const scores of allDimensionScores.values()) {
    for (const key of scores.keys()) {
      allModelKeys.add(key);
    }
  }

  // Build scorecards — only for models present in ALL dimensions
  const scorecards: ModelScorecard[] = [];

  for (const modelKey of allModelKeys) {
    const dimensionMap = new Map<string, DimensionScore>();
    let missingDimensions = false;

    for (const [evalName, scores] of allDimensionScores) {
      const ds = scores.get(modelKey);
      if (!ds) {
        missingDimensions = true;
        break;
      }
      dimensionMap.set(evalName, ds);
    }

    if (missingDimensions) continue;

    // Calculate combined percentage (mean of dimension pcts)
    const pcts = Array.from(dimensionMap.values()).map(ds => ds.pct);
    const combinedPct = pcts.length > 0
      ? pcts.reduce((a, b) => a + b, 0) / pcts.length
      : 0;

    // Sum costs and durations
    let totalCost = 0;
    let totalDurationMs = 0;
    for (const ds of dimensionMap.values()) {
      totalCost += ds.totalCost;
      totalDurationMs += ds.totalDurationMs;
    }

    const parsed = parseModelKey(modelKey);
    const firstRaw = Array.from(dimensionMap.keys())
      .map((dimName) =>
        (allTaskResults.get(dimName) ?? []).find((tr) => tr.modelKey === modelKey)?.raw,
      )
      .find((r) => r && (typeof r.provider === 'string' || typeof r.model === 'string'));
    const model =
      typeof firstRaw?.model === 'string' && firstRaw.model.trim()
        ? firstRaw.model
        : parsed.model;
    const provider =
      typeof firstRaw?.provider === 'string' && firstRaw.provider.trim()
        ? firstRaw.provider
        : parsed.provider;

    scorecards.push({
      modelKey,
      model,
      provider,
      dimensions: dimensionMap,
      combinedPct,
      totalCost,
      totalDurationMs,
    });
  }

  // Sort by combinedPct descending
  scorecards.sort((a, b) => b.combinedPct - a.combinedPct);

  return {
    scorecards,
    runInfo,
    taskResults: allTaskResults,
    timestamp: new Date(),
  };
}
