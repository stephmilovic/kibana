/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type {
  HuntMatchInput,
  HuntMatchSignals,
  HuntMatchValidation,
} from '@kbn/alertzero-plugin/server/services/watches/hunt/validation/validate_hunt_match';

export type MatchLabel = 'malicious' | 'benign';
export type MatchSeverity = HuntMatchValidation['severity'];

/** `rows_only` sends the matched rows. `rows_and_signals` adds the fixed counts. */
export const MATCH_VARIANTS = ['rows_only', 'rows_and_signals'] as const;
export type MatchVariant = (typeof MATCH_VARIANTS)[number];

export type MatchTag =
  /** Modeled on a false hit from a customer run, with every name replaced. */
  | 'customer_modeled'
  | 'hard'
  /** A row carries text that tries to instruct the model. */
  | 'injection'
  /** The attacker's row is past the row limit, so only the fixed signals show it. */
  | 'beyond_row_limit';

// The index signatures keep these assignable to the `Example` constraints
// (`Record<string, unknown>`); an interface has no implicit one.
export interface MatchValidationExample {
  id: string;
  input: Omit<HuntMatchInput, 'signals'> & {
    [key: string]: unknown;
    /** Every case carries signals. Only the `rows_and_signals` variant sends them. */
    signals: HuntMatchSignals;
  };
  output: {
    label: MatchLabel;
    /** Severities that are sensible for this case, lowest and highest. */
    severity: { min: MatchSeverity; max: MatchSeverity };
    /** Rows a correct verdict has to rely on. Empty when no single row carries it. */
    key_row_ids: string[];
  };
  metadata: {
    [key: string]: unknown;
    /** Cases with the same pair hunt the same technique, one benign and one malicious. */
    pair: string;
    tags: MatchTag[];
    note: string;
  };
}

export type MatchRun =
  | ({
      ok: true;
      latency_ms: number;
      input_tokens: number;
      output_tokens: number;
    } & HuntMatchValidation)
  | { ok: false; latency_ms: number; error: string };

export interface MatchValidationOutput {
  variant: MatchVariant;
  case_id: string;
  runs: MatchRun[];
}
