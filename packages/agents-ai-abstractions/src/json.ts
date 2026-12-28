export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonArray;

export interface JsonObject {
  [key: string]: JsonValue | undefined;
}

export type JsonArray = JsonValue[];

/**
 * Runtime token used by `getService` to look up capabilities on agents, sessions, and chat clients.
 * Supports class constructors (including abstract classes) and typed symbol tokens because
 * TypeScript interfaces erase at runtime.
 */
// biome-ignore lint/suspicious/noExplicitAny: Constructor parameter variance in TypeScript requires any[] to accept concrete subclass constructors.
export type AbstractConstructor<T> = abstract new (...args: any[]) => T;

export interface TypedServiceSymbol<T> {
  readonly id: symbol;
  readonly description?: string;
  readonly __type?: T;
}

export type ServiceToken<T> = AbstractConstructor<T> | TypedServiceSymbol<T>;

export function createServiceSymbol<T>(description: string): TypedServiceSymbol<T> {
  return { id: Symbol(description), description };
}

export function isInstanceOfToken<T>(instance: unknown, token: ServiceToken<T>): instance is T {
  if (typeof token === "function") {
    return instance instanceof token;
  }
  return false;
}

export function matchesServiceToken<T, TTarget>(
  token: ServiceToken<T>,
  target: ServiceToken<TTarget>,
): boolean {
  return (token as unknown) === (target as unknown);
}

const FORBIDDEN_PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isSafeObjectKey(key: string): boolean {
  return !FORBIDDEN_PROTOTYPE_KEYS.has(key);
}

function stripDangerousKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripDangerousKeys);
  }
  if (typeof value === "object" && value !== null) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (isSafeObjectKey(k)) {
        clean[k] = stripDangerousKeys(v);
      }
    }
    return clean;
  }
  return value;
}

/**
 * Deep-clones JSON state via serialization and strips prototype-polluting keys (`__proto__`,
 * `constructor`, `prototype`) so untrusted session payloads or plain JavaScript callers cannot
 * mutate shared references or `Object.prototype`.
 */
export function cloneJsonValue<T extends JsonValue>(value: T): T {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    throw new TypeError("Value is not JSON-serializable.");
  }
  return stripDangerousKeys(JSON.parse(serialized)) as T;
}
