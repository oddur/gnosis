import { AsyncLocalStorage } from 'node:async_hooks';
import type { LLMProvider } from '../../lib/provider';
import { applyVariant, VARIANT_FIELDS, type Variant, type VariantField } from './variants';

/**
 * Every model call of the eval goes through the provider's `generate`. This wraps it for the run: each call is counted
 * against the case and the step it belongs to (tracked with AsyncLocalStorage, so cases can run in parallel), and the
 * variant is applied to its system prompt. `restore` puts the provider back.
 */
export interface CallRecord {
  stage: string;
  inputChars: number;
  outputChars: number;
  ms: number;
  /** The variant fields applied to this call's system prompt. */
  variant?: VariantField[];
  error?: string;
}

interface CallScope {
  calls: CallRecord[];
  stage: string;
}

const scope = new AsyncLocalStorage<CallScope>();

/** Runs `run` with its calls recorded into `calls`. */
export function recordCalls<T>(calls: CallRecord[], run: () => Promise<T>): Promise<T> {
  return scope.run({ calls, stage: 'other' }, run);
}

/** Runs `run` with its calls labelled `name`, inside the current record. */
export function inStage<T>(name: string, run: () => Promise<T>): Promise<T> {
  const current = scope.getStore();
  return current ? scope.run({ calls: current.calls, stage: name }, run) : run();
}

export function instrumentProvider(provider: LLMProvider, variant: Variant): () => void {
  // Called with the provider as `this` below, and put back as it was.
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = provider.generate;
  provider.generate = async (options) => {
    const { systemPrompt, applied } = applyVariant(options.systemPrompt, variant);
    const current = scope.getStore();
    const record: CallRecord = {
      stage: current?.stage ?? 'other',
      inputChars: systemPrompt.length + options.content.length,
      outputChars: 0,
      ms: 0,
      ...(applied.length ? { variant: applied } : {}),
    };
    const started = Date.now();
    current?.calls.push(record);
    try {
      const output = await original.call(provider, { ...options, systemPrompt });
      record.outputChars = output.length;
      return output;
    } catch (error) {
      record.error = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      record.ms = Date.now() - started;
    }
  };
  return () => {
    provider.generate = original;
  };
}

/** Calls by step, and the totals: tokens estimated at four characters each. */
export function summarizeCalls(calls: readonly CallRecord[]): {
  calls: number;
  byStage: Record<string, number>;
  approxInputTokens: number;
  approxOutputTokens: number;
  failed: number;
  /** Calls each variant field was applied to. */
  variantApplied: Record<VariantField, number>;
} {
  const byStage: Record<string, number> = {};
  for (const call of calls) byStage[call.stage] = (byStage[call.stage] ?? 0) + 1;
  return {
    calls: calls.length,
    byStage,
    approxInputTokens: Math.round(calls.reduce((sum, call) => sum + call.inputChars, 0) / 4),
    approxOutputTokens: Math.round(calls.reduce((sum, call) => sum + call.outputChars, 0) / 4),
    failed: calls.filter((call) => call.error).length,
    variantApplied: Object.fromEntries(
      VARIANT_FIELDS.map((field) => [field, calls.filter((call) => call.variant?.includes(field)).length])
    ) as Record<VariantField, number>,
  };
}
