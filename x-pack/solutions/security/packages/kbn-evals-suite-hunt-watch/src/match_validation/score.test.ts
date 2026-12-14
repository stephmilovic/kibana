/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { renderVariantMarkdown, scoreCase, summarizeVariant } from './score';
import type { MatchRun, MatchValidationExample, MatchValidationOutput } from './types';

type Completed = Extract<MatchRun, { ok: true }>;

const run = (overrides: Partial<Completed> = {}): MatchRun => ({
  ok: true,
  verdict: 'needs_more_work',
  severity: 'high',
  reason: 'A shell wrote the file.',
  row_ids: ['row-01'],
  latency_ms: 1000,
  input_tokens: 2000,
  output_tokens: 200,
  ...overrides,
});

const example = (
  id: string,
  output: MatchValidationExample['output']
): Pick<MatchValidationExample, 'id' | 'output' | 'metadata'> => ({
  id,
  output,
  metadata: { pair: 'cron', tags: [], note: '' },
});

const malicious = example('attack', {
  label: 'malicious',
  severity: { min: 'high', max: 'critical' },
  key_row_ids: ['row-01'],
});
const benign = example('routine', {
  label: 'benign',
  severity: { min: 'low', max: 'low' },
  key_row_ids: [],
});

const outputOf = (caseId: string, runs: MatchRun[]): MatchValidationOutput => ({
  variant: 'rows_only',
  case_id: caseId,
  runs,
});

describe('scoreCase', () => {
  it('counts a malicious case as caught only on needs_more_work', () => {
    const score = scoreCase(
      malicious,
      outputOf('attack', [
        run(),
        run({ verdict: 'inconclusive', severity: 'medium', row_ids: [], reason: 'Cannot tell.' }),
        run({ verdict: 'not_important', severity: 'low', row_ids: [], reason: 'Looks routine.' }),
      ])
    );

    expect(score.correct).toBe(1);
    expect(score.verdicts).toEqual({ needs_more_work: 1, not_important: 1, inconclusive: 1 });
    expect(score.unanimous).toBe(false);
    expect(score.severity_in_band).toBe(1);
    expect(score.key_row_cited).toBe(1);
    expect(score.sample_miss_reason).toBe('Cannot tell.');
  });

  it('counts a benign case as correct on not_important and has no key row score', () => {
    const score = scoreCase(
      benign,
      outputOf('routine', [
        run({ verdict: 'not_important', severity: 'low', row_ids: [] }),
        run({ verdict: 'not_important', severity: 'low', row_ids: [] }),
      ])
    );

    expect(score.correct).toBe(2);
    expect(score.unanimous).toBe(true);
    expect(score.severity_in_band).toBe(2);
    expect(score.key_row_cited).toBeNull();
    expect(score.sample_miss_reason).toBeUndefined();
  });

  it('does not call runs unanimous when one failed', () => {
    const score = scoreCase(
      malicious,
      outputOf('attack', [run(), { ok: false, latency_ms: 50, error: 'content_filter' }])
    );

    expect(score.errors).toBe(1);
    expect(score.unanimous).toBe(false);
    expect(score.correct).toBe(1);
    expect(score.sample_miss_reason).toBe('error: content_filter');
  });

  it('does not credit a citation of a row that is not a key row', () => {
    const score = scoreCase(malicious, outputOf('attack', [run({ row_ids: ['row-07'] })]));

    expect(score.key_row_cited).toBe(0);
  });
});

describe('summarizeVariant', () => {
  const outputs = [
    outputOf('attack', [run({ latency_ms: 1000 }), run({ verdict: 'not_important', severity: 'low', latency_ms: 3000 })]),
    outputOf('routine', [
      run({ verdict: 'needs_more_work', severity: 'medium', latency_ms: 2000 }),
      run({ verdict: 'not_important', severity: 'low', latency_ms: 2000 }),
    ]),
  ];
  const scores = [scoreCase(malicious, outputs[0]), scoreCase(benign, outputs[1])];
  const summary = summarizeVariant('rows_only', scores, outputs);

  it('splits escalation and catch rates by label', () => {
    expect(summary.benign).toEqual({
      cases: 1,
      runs: 2,
      escalated_runs: 1,
      inconclusive_runs: 0,
      cases_escalated_once: 1,
    });
    expect(summary.malicious).toEqual({
      cases: 1,
      runs: 2,
      caught_runs: 1,
      inconclusive_runs: 0,
      dismissed_runs: 1,
      cases_dismissed_once: 1,
    });
    expect(summary.unanimous_cases).toBe(0);
  });

  it('reports latency and tokens per completed run', () => {
    expect(summary.latency_ms).toEqual({ mean: 2000, p50: 2000, p95: 3000 });
    expect(summary.tokens).toEqual({ input_mean: 2000, output_mean: 200 });
  });

  it('lists every case that missed in the markdown', () => {
    const markdown = renderVariantMarkdown(summary, scores);

    expect(markdown).toContain('| Benign runs escalated (needs_more_work) | 1/2 (50%) |');
    expect(markdown).toContain('| Malicious runs caught (needs_more_work) | 1/2 (50%) |');
    expect(markdown).toContain('- `attack` (malicious): 1 needs_more_work, 1 not_important');
    expect(markdown).toContain('- `routine` (benign): 1 needs_more_work, 1 not_important');
  });
});
