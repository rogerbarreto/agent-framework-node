import type { EmbeddingModelV4 } from "@ai-sdk/provider";
import type { UsageDetails } from "./contents.js";
import { isInstanceOfToken, matchesServiceToken, type ServiceToken } from "./json.js";

export interface Embedding<TVector = number[]> {
  readonly vector: TVector;
  readonly modelId?: string;
  readonly dimensions?: number;
}

export interface GeneratedEmbeddings<TVector = number[]> {
  readonly embeddings: readonly Embedding<TVector>[];
  readonly usage?: UsageDetails;
  readonly rawRepresentation?: unknown;
}

export interface EmbeddingGenerationOptions {
  readonly dimensions?: number;
  readonly signal?: AbortSignal;
  readonly additionalProperties?: Record<string, unknown>;
}

export class EmbeddingGeneratorMetadata {
  public readonly providerName?: string;
  public readonly defaultModelId?: string;

  public constructor(options?: { providerName?: string; defaultModelId?: string }) {
    this.providerName = options?.providerName;
    this.defaultModelId = options?.defaultModelId;
  }
}

export interface EmbeddingGenerator<TInput = string, TVector = number[]> {
  generate(
    values: readonly TInput[],
    options?: EmbeddingGenerationOptions,
  ): Promise<GeneratedEmbeddings<TVector>>;

  getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined;
}

export function isEmbeddingModelV4(value: unknown): value is EmbeddingModelV4 {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<EmbeddingModelV4>;
  return (
    candidate.specificationVersion === "v4" &&
    typeof candidate.provider === "string" &&
    typeof candidate.modelId === "string" &&
    typeof candidate.doEmbed === "function"
  );
}

export class LanguageModelEmbeddingGenerator implements EmbeddingGenerator<string, number[]> {
  public readonly model: EmbeddingModelV4;
  private readonly metadata: EmbeddingGeneratorMetadata;

  public constructor(model: EmbeddingModelV4) {
    this.model = model;
    this.metadata = new EmbeddingGeneratorMetadata({
      providerName: model.provider,
      defaultModelId: model.modelId,
    });
  }

  public async generate(
    values: readonly string[],
    options?: EmbeddingGenerationOptions,
  ): Promise<GeneratedEmbeddings<number[]>> {
    options?.signal?.throwIfAborted();
    const result = await this.model.doEmbed({
      values: [...values],
      dimensions: options?.dimensions,
      abortSignal: options?.signal,
    });

    return {
      embeddings: result.embeddings.map((vector) => ({
        vector,
        modelId: this.model.modelId,
        dimensions: vector.length,
      })),
      usage:
        result.usage !== undefined
          ? {
              inputTokenCount: result.usage.tokens,
              totalTokenCount: result.usage.tokens,
            }
          : undefined,
      rawRepresentation: result,
    };
  }

  public getService<T>(serviceType: ServiceToken<T>, serviceKey?: unknown): T | undefined {
    if (serviceKey === undefined) {
      if (matchesServiceToken(serviceType, EmbeddingGeneratorMetadata)) {
        return this.metadata as T;
      }
      if (isInstanceOfToken(this, serviceType)) {
        return this as unknown as T;
      }
    }
    return undefined;
  }
}

export function asEmbeddingGenerator(source: EmbeddingModelV4): LanguageModelEmbeddingGenerator;
export function asEmbeddingGenerator<TInput = string, TVector = number[]>(
  source: EmbeddingGenerator<TInput, TVector>,
): EmbeddingGenerator<TInput, TVector>;
export function asEmbeddingGenerator<TInput = string, TVector = number[]>(
  source: EmbeddingModelV4 | EmbeddingGenerator<TInput, TVector>,
): EmbeddingGenerator<TInput, TVector> | LanguageModelEmbeddingGenerator {
  if (isEmbeddingModelV4(source)) {
    return new LanguageModelEmbeddingGenerator(source);
  }
  return source;
}
