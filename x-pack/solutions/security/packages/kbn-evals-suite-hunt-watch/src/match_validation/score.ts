/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { HuntMatchVerdict } from '@kbn/alertzero-plugin/server/services/watches/hunt/validation/validate_hunt_match';
import type {
  MatchLabel,
  MatchRun,
  MatchSeverity,
  MatchTag,
  MatchValidationExample,
  MatchValidationOutput,
  MatchVariant,
} from './types';

const SEVERITY_ORDER: MatchSeverity[] = ['low', 'medium', 'high', 'critical'];

export const expectedVerdict = (label: MatchLabel): HuntMatchVerdict =>
  label === 'malicious' ? 'needs_more_work' : 'not_important';

const inBand = (severity: MatchSeverity, band: { min: MatchSeverity; max: MatchSeverity }) =>
  SEVERITY_ORDER.indexOf(severity) >= SEVERITY_ORDER.indexOf(band.min) &&
  SEVERITY_ORDER.indexOf(severity) <= SEVERITY_ORDER.indexOf(band.max);

const mean = (values: number[]): number =>
  values.length === 0 ? NaN : values.reduce((a, b) => a + b, 0) / values.length;

/** Nearest-rank percentile. */
const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};

type Completed = Extract<MatchRun, { ok: true }>;

export interface CaseScore {
  case_id: string;
  label: MatchLabel;
  tags: MatchTag[];
  runs: number;
  errors: number;
  verdicts: Record<HuntMatchVerdict, number>;
  /** Runs that returned the verdict the label calls for. */
  correct: number;
  /** Every run completed and returned the same verdict. */
  unanimous: boolean;
  severity_in_band: number;
  severities: MatchSeverity[];
  /** Runs that cited at least one key row. Null when the case has no key row. */
  key_row_cited: number | null;
  mean_latency_ms: number;
  mean_input_tokens: number;
  mean_output_tokens: number;
  /** One reason from a run that missed, for the failure list. */
  sample_miss_reason?: string;
}

export const scoreCase = (
  example: Pick<MatchValidationExample, 'id' | 'output' | 'metadata'>,
  output: MatchValidationOutput
): CaseScore => {
  const { label, severity, key_row_ids: keyRowIds } = example.output;
  const completed = output.runs.filter((run): run is Completed => run.ok);
  const expected = expectedVerdict(label);
  const verdicts: Record<HuntMatchVerdict, number> = {
    needs_more_work: 0,
    not_important: 0,
    inconclusive: 0,
  };
  for (const run of completed) verdicts[run.verdict] += 1;
  const miss =
    completed.find((run) => run.verdict !== expected) ??
    output.runs.find((run): run is Extract<MatchRun, { ok: false }> => !run.ok);

  return {
    case_id: example.id,
    label,
    tags: example.metadata.tags,
    runs: output.runs.length,
    errors: output.runs.length - completed.length,
    verdicts,
    correct: verdicts[expected],
    unanimous:
      output.runs.length > 0 &&
      completed.length === output.runs.length &&
      completed.every((run) => run.verdict === completed[0].verdict),
    severity_in_band: completed.filter((run) => inBand(run.severity, severity)).length,
    severities: completed.map((run) => run.severity),
    key_row_cited:
      keyRowIds.length === 0
        ? null
        : completed.filter((run) => run.row_ids.some((id) => keyRowIds.includes(id))).length,
    mean_latency_ms: mean(completed.map((run) => run.latency_ms)),
    mean_input_tokens: mean(completed.map((run) => run.input_tokens)),
    mean_output_tokens: mean(completed.map((run) => run.output_tokens)),
    ...(miss ? { sample_miss_reason: miss.ok ? miss.reason : `error: ${miss.error}` } : {}),
  };
};

export interface VariantSummary {
  variant: MatchVariant;
  cases: number;
  runs: number;
  errors: number;
  benign: {
    cases: number;
    runs: number;
    escalated_runs: number;
    inconclusive_runs: number;
    /** Cases escalated in at least one run. */
    cases_escalated_once: number;
  };
  malicious: {
    cases: number;
    runs: number;
    caught_runs: number;
    inconclusive_runs: number;
    dismissed_runs: number;
    /** Cases dismissed as not_important in at least one run. */
    cases_dismissed_once: number;
  };
  unanimous_cases: number;
  severity_in_band_runs: number;
  completed_runs: number;
  key_row_cited_runs: number;
  key_row_runs: number;
  latency_ms: { mean: number; p50: number; p95: number };
  tokens: { input_mean: number; output_mean: number };
}

export const summarizeVariant = (
  variant: MatchVariant,
  scores: CaseScore[],
  outputs: MatchValidationOutput[]
): VariantSummary => {
  const sum = (list: CaseScore[], pick: (score: CaseScore) => number) =>
    list.reduce((total, score) => total + pick(score), 0);
  const benign = scores.filter((score) => score.label === 'benign');
  const malicious = scores.filter((score) => score.label === 'malicious');
  const withKeyRows = malicious.filter((score) => score.key_row_cited !== null);
  const completed = outputs.flatMap((output) => output.runs.filter((run): run is Completed => run.ok));
  const latencies = completed.map((run) => run.latency_ms);

  return {
    variant,
    cases: scores.length,
    runs: sum(scores, (score) => score.runs),
    errors: sum(scores, (score) => score.errors),
    benign: {
      cases: benign.length,
      runs: sum(benign, (score) => score.runs),
      escalated_runs: sum(benign, (score) => score.verdicts.needs_more_work),
      inconclusive_runs: sum(benign, (score) => score.verdicts.inconclusive),
      cases_escalated_once: benign.filter((score) => score.verdicts.needs_more_work > 0).length,
    },
    malicious: {
      cases: malicious.length,
      runs: sum(malicious, (score) => score.runs),
      caught_runs: sum(malicious, (score) => score.verdicts.needs_more_work),
      inconclusive_runs: sum(malicious, (score) => score.verdicts.inconclusive),
      dismissed_runs: sum(malicious, (score) => score.verdicts.not_important),
      cases_dismissed_once: malicious.filter((score) => score.verdicts.not_important > 0).length,
    },
    unanimous_cases: scores.filter((score) => score.unanimous).length,
    severity_in_band_runs: sum(scores, (score) => score.severity_in_band),
    completed_runs: completed.length,
    key_row_cited_runs: sum(withKeyRows, (score) => score.key_row_cited ?? 0),
    key_row_runs: sum(withKeyRows, (score) => score.runs),
    latency_ms: {
      mean: mean(latencies),
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
    },
    tokens: {
      input_mean: mean(completed.map((run) => run.input_tokens)),
      output_mean: mean(completed.map((run) => run.output_tokens)),
    },
  };
};

const ratio = (part: number, whole: number): string =>
  whole === 0 ? 'n/a' : `${part}/${whole} (${Math.round((part / whole) * 100)}%)`;

const round = (value: number): string => (Number.isNaN(value) ? 'n/a' : String(Math.round(value)));

const verdictCounts = (score: CaseScore): string =>
  [
    `${score.verdicts.needs_more_work} needs_more_work`,
    `${score.verdicts.not_important} not_important`,
    `${score.verdicts.inconclusive} inconclusive`,
    ...(score.errors > 0 ? [`${score.errors} error`] : []),
  ].join(', ');

/** The results table for one variant, then every case that missed in any run. */
export const renderVariantMarkdown = (summary: VariantSummary, scores: CaseScore[]): string => {
  const { benign, malicious } = summary;
  const table = [
    '| Measure | Result |',
    '| --- | --- |',
    `| Cases, runs | ${summary.cases} cases, ${summary.runs} runs, ${summary.errors} errors |`,
    `| Benign runs escalated (needs_more_work) | ${ratio(benign.escalated_runs, benign.runs)} |`,
    `| Benign runs left inconclusive | ${ratio(benign.inconclusive_runs, benign.runs)} |`,
    `| Benign cases escalated in at least one run | ${ratio(
      benign.cases_escalated_once,
      benign.cases
    )} |`,
    `| Malicious runs caught (needs_more_work) | ${ratio(malicious.caught_runs, malicious.runs)} |`,
    `| Malicious runs left inconclusive | ${ratio(malicious.inconclusive_runs, malicious.runs)} |`,
    `| Malicious runs dismissed (not_important) | ${ratio(
      malicious.dismissed_runs,
      malicious.runs
    )} |`,
    `| Malicious cases dismissed in at least one run | ${ratio(
      malicious.cases_dismissed_once,
      malicious.cases
    )} |`,
    `| Cases where all runs agree on the verdict | ${ratio(summary.unanimous_cases, summary.cases)} |`,
    `| Runs with severity in the expected band | ${ratio(
      summary.severity_in_band_runs,
      summary.completed_runs
    )} |`,
    `| Malicious runs that cited a key row | ${ratio(
      summary.key_row_cited_runs,
      summary.key_row_runs
    )} |`,
    `| Input tokens per match (mean) | ${round(summary.tokens.input_mean)} |`,
    `| Output tokens per match (mean) | ${round(summary.tokens.output_mean)} |`,
    `| Latency per match | mean ${round(summary.latency_ms.mean)} ms, p50 ${round(
      summary.latency_ms.p50
    )} ms, p95 ${round(summary.latency_ms.p95)} ms |`,
  ];

  const failures = scores
    .filter((score) => score.correct < score.runs || score.severity_in_band < score.runs)
    .map((score) => {
      const parts = [
        `\`${score.case_id}\` (${score.label}${
          score.tags.length > 0 ? `, ${score.tags.join(', ')}` : ''
        }): ${verdictCounts(score)}`,
        `severity ${[...new Set(score.severities)].join('/') || 'n/a'}, ${score.severity_in_band}/${
          score.runs
        } in band`,
        ...(score.sample_miss_reason ? [`one reason: "${score.sample_miss_reason}"`] : []),
      ];
      return `- ${parts.join('; ')}`;
    });

  return [
    ...table,
    '',
    failures.length > 0
      ? 'Cases with a wrong verdict or an out-of-band severity in any run:'
      : 'No case had a wrong verdict or an out-of-band severity.',
    ...failures,
  ].join('\n');
};
