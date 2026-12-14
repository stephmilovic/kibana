/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import Fs from 'fs';
import Path from 'path';
import { evaluate, getInferenceEndpointId, tags } from '@kbn/evals';
import type { InferenceConnector } from '@kbn/inference-common';
import { matchValidationDataset } from '../../datasets/match_validation';
import { createMatchEvaluators } from '../../src/match_validation/evaluators';
import { runMatchValidation } from '../../src/match_validation/run_match_validation';
import {
  renderVariantMarkdown,
  scoreCase,
  summarizeVariant,
} from '../../src/match_validation/score';
import {
  MATCH_VARIANTS,
  type MatchValidationExample,
  type MatchValidationOutput,
} from '../../src/match_validation/types';

/** Times each case is validated. Agreement between the runs is one of the measures. */
const RUNS_PER_CASE = Number(process.env.HUNT_MATCH_VALIDATOR_RUNS) || 5;
/** Directory for the raw runs and the results table. Nothing is written when unset. */
const OUT_DIR = process.env.HUNT_MATCH_VALIDATOR_OUT;

/**
 * A JSON file of cases to run in place of the built-in dataset. Cases built from real
 * report text stay outside the repo and are passed in here.
 */
const DATASET_FILE = process.env.HUNT_MATCH_VALIDATOR_DATASET;

const dataset: MatchValidationExample[] = DATASET_FILE
  ? JSON.parse(Fs.readFileSync(DATASET_FILE, 'utf8'))
  : matchValidationDataset;

const examples: MatchValidationExample[] = dataset.map((example) => ({
  ...example,
  // The executor forwards `metadata` to the task and the evaluators, not `id`.
  metadata: { ...example.metadata, case_id: example.id },
}));
const exampleById = new Map(examples.map((example) => [example.id, example]));

evaluate.describe(
  'Hunt match validator experiment',
  { tag: tags.serverless.security.complete },
  () => {
    for (const variant of MATCH_VARIANTS) {
      evaluate(
        `validates Behavior Hunt matches: ${variant}`,
        async ({ inferenceClient, executorClient, connector, log }) => {
          const connectorId = getInferenceEndpointId(connector) ?? connector.id;
          const inferenceConnector: InferenceConnector | undefined = (
            await inferenceClient.listConnectors()
          ).find((candidate) => candidate.connectorId === connectorId);
          if (!inferenceConnector) {
            throw new Error(`Connector ${connectorId} is not available to the inference plugin`);
          }

          const outputs: MatchValidationOutput[] = [];
          await executorClient.runExperiment(
            {
              name: `hunt-match-validation: ${variant}`,
              datasets: [
                {
                  name: `hunt-match-validation: ${variant}`,
                  description: `Behavior Hunt match validator, ${variant}, ${RUNS_PER_CASE} runs per case`,
                  examples,
                },
              ],
              concurrency: 2,
              task: async ({ metadata }) => {
                const example = exampleById.get(String(metadata.case_id));
                if (!example) throw new Error(`Unknown case ${String(metadata.case_id)}`);
                const output = await runMatchValidation({
                  example,
                  variant,
                  runs: RUNS_PER_CASE,
                  connector: inferenceConnector,
                  inferenceClient,
                });
                outputs.push(output);
                return output;
              },
            },
            createMatchEvaluators()
          );

          const scores = outputs.map((output) => {
            const example = exampleById.get(output.case_id);
            if (!example) throw new Error(`Unknown case ${output.case_id}`);
            return scoreCase(example, output);
          });
          const summary = summarizeVariant(variant, scores, outputs);
          const markdown = renderVariantMarkdown(summary, scores);
          log.info(`Match validator, ${variant}, model ${connectorId}:\n${markdown}`);

          if (OUT_DIR) {
            Fs.mkdirSync(OUT_DIR, { recursive: true });
            Fs.writeFileSync(
              Path.join(OUT_DIR, `${variant}.json`),
              JSON.stringify({ model: connectorId, summary, scores, outputs }, null, 2)
            );
            Fs.writeFileSync(Path.join(OUT_DIR, `${variant}.md`), `${markdown}\n`);
          }
        }
      );
    }
  }
);
