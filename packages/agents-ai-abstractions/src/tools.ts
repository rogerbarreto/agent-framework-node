import type { JSONSchema7 } from "@ai-sdk/provider";
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "@standard-schema/spec";

export interface AITool {
  readonly kind: string;
  readonly name: string;
  readonly description?: string;
  readonly additionalProperties?: Readonly<Record<string, unknown>>;
}

export interface AIFunctionExecutionContext {
  readonly callId?: string;
  readonly signal?: AbortSignal;
}

export type AnyStandardSchema<TInput = unknown, TOutput = TInput> = StandardSchemaV1<
  TInput,
  TOutput
> & {
  readonly "~standard": {
    readonly jsonSchema?: StandardJSONSchemaV1.Converter;
  };
};

export interface AIFunction<TInput = Record<string, unknown>, TOutput = unknown> extends AITool {
  readonly kind: "function";
  readonly jsonSchema: JSONSchema7;
  readonly schema?: AnyStandardSchema<unknown, TInput>;
  invoke(rawArguments: unknown, context?: AIFunctionExecutionContext): Promise<TOutput>;
}

export interface ApprovalRequiredAIFunction<TInput = Record<string, unknown>, TOutput = unknown>
  extends AITool {
  readonly kind: "approvalRequiredFunction";
  readonly innerFunction: AIFunction<TInput, TOutput>;
  readonly jsonSchema: JSONSchema7;
}

export interface CreateAIFunctionOptions<TSchema extends AnyStandardSchema | undefined, TOutput> {
  readonly name: string;
  readonly description?: string;
  readonly schema?: TSchema;
  readonly jsonSchema?: JSONSchema7;
  readonly additionalProperties?: Readonly<Record<string, unknown>>;
  readonly execute: (
    input: TSchema extends StandardSchemaV1
      ? StandardSchemaV1.InferOutput<TSchema>
      : Record<string, unknown>,
    context: AIFunctionExecutionContext,
  ) => TOutput | Promise<TOutput>;
}

const DEFAULT_OBJECT_SCHEMA: JSONSchema7 = {
  type: "object",
  properties: {},
  additionalProperties: true,
};

function hasStandardJsonSchema(
  schema: AnyStandardSchema,
): schema is StandardSchemaV1 & StandardJSONSchemaV1 {
  const props = schema["~standard"] as Partial<StandardJSONSchemaV1.Props>;
  return typeof props.jsonSchema?.input === "function";
}

/**
 * Extracts a draft-07 JSON Schema from a Standard JSON Schema validator when supported,
 * falling back to draft-2020-12 or an explicit caller-supplied `jsonSchema`.
 */
export function resolveToolJsonSchema(
  schema?: AnyStandardSchema,
  explicitJsonSchema?: JSONSchema7,
): JSONSchema7 {
  if (explicitJsonSchema) {
    return explicitJsonSchema;
  }
  if (schema && hasStandardJsonSchema(schema)) {
    for (const target of ["draft-07", "draft-2020-12"] as const) {
      try {
        return schema["~standard"].jsonSchema.input({ target }) as JSONSchema7;
      } catch {
        // Try the next target supported by the schema vendor.
      }
    }
  }
  return DEFAULT_OBJECT_SCHEMA;
}

function formatStandardIssues(issues: readonly StandardSchemaV1.Issue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path
        ?.map((segment) =>
          typeof segment === "object" && segment !== null && "key" in segment
            ? String(segment.key)
            : String(segment),
        )
        .join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    })
    .join("; ");
}

export function createAIFunction<
  TSchema extends AnyStandardSchema | undefined = undefined,
  TOutput = unknown,
>(
  options: CreateAIFunctionOptions<TSchema, TOutput>,
): AIFunction<
  TSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<TSchema>
    : Record<string, unknown>,
  TOutput
> {
  type TResolvedInput = TSchema extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<TSchema>
    : Record<string, unknown>;

  const jsonSchema = resolveToolJsonSchema(options.schema, options.jsonSchema);

  return {
    kind: "function",
    name: options.name,
    description: options.description,
    jsonSchema,
    schema: options.schema as AnyStandardSchema<unknown, TResolvedInput> | undefined,
    additionalProperties: options.additionalProperties,
    async invoke(
      rawArguments: unknown,
      context: AIFunctionExecutionContext = {},
    ): Promise<TOutput> {
      context.signal?.throwIfAborted();

      // Always validate model-supplied tool arguments before execution because tool inputs
      // cross an untrusted model boundary.
      if (options.schema) {
        const validation = await options.schema["~standard"].validate(rawArguments ?? {});
        if (validation.issues) {
          throw new TypeError(
            `Invalid arguments for tool '${options.name}': ${formatStandardIssues(validation.issues)}`,
          );
        }
        return await options.execute(validation.value as TResolvedInput, context);
      }

      const normalized =
        typeof rawArguments === "object" && rawArguments !== null
          ? (rawArguments as TResolvedInput)
          : ({} as TResolvedInput);
      return await options.execute(normalized, context);
    },
  };
}

export function requireApproval<TInput, TOutput>(
  fn: AIFunction<TInput, TOutput>,
): ApprovalRequiredAIFunction<TInput, TOutput> {
  return {
    kind: "approvalRequiredFunction",
    name: fn.name,
    description: fn.description,
    jsonSchema: fn.jsonSchema,
    innerFunction: fn,
    additionalProperties: fn.additionalProperties,
  };
}

export function isAIFunction(tool: AITool): tool is AIFunction<unknown, unknown> {
  return tool.kind === "function";
}

export function isApprovalRequiredAIFunction(
  tool: AITool,
): tool is ApprovalRequiredAIFunction<unknown, unknown> {
  return tool.kind === "approvalRequiredFunction";
}
