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

/**
 * Deep-clones JSON state via serialization so callers and concurrent session branches
 * cannot mutate shared in-memory references.
 */
export function cloneJsonValue<T extends JsonValue>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
