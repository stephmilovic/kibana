/*
 * Copyright Elasticsearch B.V. and/or licensed to Elasticsearch B.V. under one
 * or more contributor license agreements. Licensed under the Elastic License
 * 2.0; you may not use this file except in compliance with the Elastic License
 * 2.0.
 */

import type { ScopedModel } from '@kbn/agent-builder-server';
import type {
  BoundInferenceClient,
  ChatCompleteAPI,
  InferenceConnector,
} from '@kbn/inference-common';
import { InferenceChatModel } from '@kbn/inference-langchain';
import { validateHuntMatch } from '@kbn/alertzero-plugin/server/services/watches/hunt/validation/validate_hunt_match';
import type {
  MatchRun,
  MatchValidationExample,
  MatchValidationOutput,
  MatchVariant,
} from './types';

interface Usage {
  input_tokens: number;
  output_tokens: number;
}

/**
 * The model shape the hunt hands to `invokeHuntStructured`, built on the eval
 * run's inference client. Every completion adds its token counts to `usage`.
 */
const recordingModel = (
  connector: InferenceConnector,
  inferenceClient: BoundInferenceClient,
  usage: Usage
): ScopedModel => {
  const chatComplete = (async (options: Parameters<BoundInferenceClient['chatComplete']>[0]) => {
    const response = await inferenceClient.chatComplete({ ...options, stream: false });
    usage.input_tokens += response.tokens?.prompt ?? 0;
    usage.output_tokens += response.tokens?.completion ?? 0;
    return response;
  }) as unknown as ChatCompleteAPI;

  return {
    connector,
    inferenceClient,
    chatModel: new InferenceChatModel({ connector, chatComplete }),
  };
};

const runOnce = async ({
  example,
  variant,
  connector,
  inferenceClient,
}: {
  example: MatchValidationExample;
  variant: MatchVariant;
  connector: InferenceConnector;
  inferenceClient: BoundInferenceClient;
}): Promise<MatchRun> => {
  const usage: Usage = { input_tokens: 0, output_tokens: 0 };
  const { signals, ...rowsOnly } = example.input;
  const startedAt = Date.now();
  try {
    const validation = await validateHuntMatch({
      model: recordingModel(connector, inferenceClient, usage),
      input: variant === 'rows_and_signals' ? { ...rowsOnly, signals } : rowsOnly,
    });
    return { ok: true, latency_ms: Date.now() - startedAt, ...usage, ...validation };
  } catch (err) {
    return {
      ok: false,
      latency_ms: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
};

/** Validates one case `runs` times, all at once. */
export const runMatchValidation = async ({
  example,
  variant,
  runs,
  connector,
  inferenceClient,
}: {
  example: MatchValidationExample;
  variant: MatchVariant;
  runs: number;
  connector: InferenceConnector;
  inferenceClient: BoundInferenceClient;
}): Promise<MatchValidationOutput> => ({
  variant,
  case_id: example.id,
  runs: await Promise.all(
    Array.from({ length: runs }, () => runOnce({ example, variant, connector, inferenceClient }))
  ),
});
