import type { JSONSchema7 } from "@ai-sdk/provider";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { ChatResponseFormat } from "./chat-client.js";
import { type AnyStandardSchema, resolveToolJsonSchema } from "./tools.js";

export const STRUCTURED_OUTPUT_WRAPPER_PROPERTY = "data";

function schemaRepresentsObject(schema?: JSONSchema7): boolean {
  if (!schema || typeof schema !== "object") {
    return false;
  }
  return schema.type === "object";
}

/**
 * Wraps non-object JSON Schemas (primitives, arrays, enums) inside `{ type: "object", properties: { data: ... } }`
 * because upstream LLM structured-output endpoints require an object root schema, matching `.NET`
 * `StructuredOutputSchemaUtilities.WrapNonObjectSchema`.
 */
export function wrapNonObjectSchema(format: {
  readonly schema: JSONSchema7;
  readonly schemaName?: string;
  readonly schemaDescription?: string;
}): {
  readonly responseFormat: Extract<ChatResponseFormat, { type: "json" }>;
  readonly isWrappedInObject: boolean;
} {
  if (schemaRepresentsObject(format.schema)) {
    return {
      responseFormat: {
        type: "json",
        schema: format.schema,
        schemaName: format.schemaName,
        schemaDescription: format.schemaDescription,
      },
      isWrappedInObject: false,
    };
  }

  const wrappedSchema: JSONSchema7 = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      [STRUCTURED_OUTPUT_WRAPPER_PROPERTY]: format.schema,
    },
    additionalProperties: false,
    required: [STRUCTURED_OUTPUT_WRAPPER_PROPERTY],
  };

  return {
    responseFormat: {
      type: "json",
      schema: wrappedSchema,
      schemaName: format.schemaName,
      schemaDescription: format.schemaDescription,
    },
    isWrappedInObject: true,
  };
}

/**
 * Extracts the first complete top-level JSON value from a string, handling models that accidentally
 * emit trailing objects or whitespace after a tool round-trip (matching `.NET` `AgentResponse<T>`).
 */
export function parseFirstTopLevelJson(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) {
    throw new Error("The response did not contain JSON to be deserialized.");
  }

  try {
    return JSON.parse(trimmed);
  } catch (initialError) {
    const firstChar = trimmed[0];
    if (firstChar !== "{" && firstChar !== "[") {
      throw initialError;
    }

    // Scan for the closing delimiter of the first top-level JSON object or array while respecting strings and escapes.
    const openChar = firstChar;
    const closeChar = openChar === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\" && inString) {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) {
        continue;
      }
      if (ch === openChar) {
        depth++;
      } else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          return JSON.parse(trimmed.slice(0, i + 1));
        }
      }
    }

    throw initialError;
  }
}

export function unwrapResponseValue(parsed: unknown, isWrappedInObject: boolean): unknown {
  if (
    isWrappedInObject &&
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    STRUCTURED_OUTPUT_WRAPPER_PROPERTY in parsed
  ) {
    return (parsed as Record<string, unknown>)[STRUCTURED_OUTPUT_WRAPPER_PROPERTY];
  }
  return parsed;
}

export interface StructuredOutputSpec<T> {
  readonly schema?: AnyStandardSchema<unknown, T>;
  readonly jsonSchema?: JSONSchema7;
  readonly schemaName?: string;
  readonly schemaDescription?: string;
}

export function normalizeStructuredOutputSpec<T>(
  input: AnyStandardSchema<unknown, T> | StructuredOutputSpec<T>,
): StructuredOutputSpec<T> {
  if ("~standard" in input) {
    return { schema: input };
  }
  return input;
}

export async function validateStructuredValue<T>(
  rawValue: unknown,
  spec: StructuredOutputSpec<T>,
): Promise<T> {
  if (!spec.schema) {
    if (rawValue === null || rawValue === undefined) {
      throw new Error("The deserialized structured response is null or undefined.");
    }
    return rawValue as T;
  }

  const result: StandardSchemaV1.Result<T> = await spec.schema["~standard"].validate(rawValue);
  if (result.issues) {
    const details = result.issues.map((i) => i.message).join("; ");
    throw new TypeError(`Structured output failed schema validation: ${details}`);
  }
  return result.value;
}

export function resolveStructuredJsonSchema<T>(spec: StructuredOutputSpec<T>): JSONSchema7 {
  if (spec.jsonSchema) {
    return spec.jsonSchema;
  }
  if (spec.schema) {
    return resolveToolJsonSchema(spec.schema);
  }
  throw new Error(
    "Structured output requires either a StandardJSONSchemaV1-capable `schema` or an explicit `jsonSchema`.",
  );
}
