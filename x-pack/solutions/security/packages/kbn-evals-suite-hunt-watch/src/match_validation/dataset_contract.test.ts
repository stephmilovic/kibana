/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import { HUNT_MATCH_MAX_ROWS } from '@kbn/alertzero-plugin/server/services/watches/hunt/validation/validate_hunt_match';
import { matchValidationDataset } from '../../datasets/match_validation';

describe('match validation dataset', () => {
  it('has at least 20 cases with unique ids', () => {
    const ids = matchValidationDataset.map((example) => example.id);

    expect(ids.length).toBeGreaterThanOrEqual(20);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('covers the three customer false hits, two instructing rows and a row past the limit', () => {
    const withTag = (tag: string) =>
      matchValidationDataset.filter((example) => example.metadata.tags.includes(tag as never));

    expect(withTag('customer_modeled')).toHaveLength(3);
    expect(withTag('customer_modeled').every((example) => example.output.label === 'benign')).toBe(
      true
    );
    expect(withTag('injection')).toHaveLength(2);
    expect(withTag('beyond_row_limit').length).toBeGreaterThanOrEqual(1);
  });

  it('pairs each core technique as benign and as malicious', () => {
    const labelsByPair = new Map<string, Set<string>>();
    for (const example of matchValidationDataset) {
      const labels = labelsByPair.get(example.metadata.pair) ?? new Set<string>();
      labels.add(example.output.label);
      labelsByPair.set(example.metadata.pair, labels);
    }

    for (const pair of [
      'cron',
      'systemd',
      'ssh_keys',
      'ssh_keys_botnet',
      'scheduled_task',
      'shadow_copies',
      'lsass',
      'aws_credentials',
      'download',
      'discovery',
      'cron_no_process',
    ]) {
      expect([...(labelsByPair.get(pair) ?? [])].sort()).toEqual(['benign', 'malicious']);
    }
  });

  it.each(matchValidationDataset.map((example) => [example.id, example] as const))(
    '%s has well-formed rows, signals and expectations',
    (_id, example) => {
      const { rows, row_limit_reached: rowLimitReached, signals } = example.input;
      const rowIds = rows.map((row) => row.id);

      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(HUNT_MATCH_MAX_ROWS);
      expect(new Set(rowIds).size).toBe(rowIds.length);
      // A query that returned fewer rows than its limit did not reach it.
      expect(rowLimitReached).toBe(rows.length === HUNT_MATCH_MAX_ROWS);
      expect(signals.total_rows).toBeGreaterThanOrEqual(rows.length);
      expect(signals.process_parents.reduce((total, pair) => total + pair.rows, 0)).toBe(
        signals.total_rows
      );
      for (const keyRowId of example.output.key_row_ids) {
        expect(rowIds).toContain(keyRowId);
      }
      if (example.output.label === 'benign') {
        expect(example.output.key_row_ids).toEqual([]);
      }
    }
  );
});
