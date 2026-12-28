import { describe, expect, it } from "vitest";
import {
  createApprovalResponse,
  createTextMessage,
  functionCallContent,
  functionResultContent,
  getAgentRequestMessageSourceId,
  getAgentRequestMessageSourceType,
  getMessagesText,
  getMessageText,
  normalizeChatMessages,
  textContent,
  withAgentRequestMessageSource,
} from "../../src/index.js";

describe("messages and contents", () => {
  it("constructs AIContent variants and approval responses cleanly", () => {
    // Arrange
    const call = functionCallContent("call_1", "deploy", { env: "staging" });
    const req = {
      kind: "functionApprovalRequest" as const,
      id: "apr_1",
      functionCall: call,
    };

    // Act
    const approved = createApprovalResponse(req, true, "Looks safe");
    const result = functionResultContent("call_1", { ok: true }, { name: "deploy" });

    // Assert
    expect(approved).toEqual({
      kind: "functionApprovalResponse",
      id: "apr_1",
      approved: true,
      functionCall: call,
      reason: "Looks safe",
    });
    expect(result.name).toBe("deploy");
    expect(result.result).toEqual({ ok: true });
  });

  it("extracts text and normalizes string, single message, and array inputs", () => {
    // Arrange
    const m1 = {
      role: "user" as const,
      contents: [
        textContent("Hello "),
        { kind: "reasoning" as const, text: "thinking" },
        textContent("world"),
      ],
    };
    const m2 = createTextMessage("assistant", "Second line");

    // Act & Assert
    expect(getMessageText(m1)).toBe("Hello world");
    expect(getMessagesText([m1, { role: "assistant", contents: [] }, m2])).toBe(
      "Hello world\nSecond line",
    );
    expect(normalizeChatMessages("Hi")).toHaveLength(1);
    expect(normalizeChatMessages(m2)).toEqual([m2]);
    expect(normalizeChatMessages([m1, m2])).toEqual([m1, m2]);
  });

  it("stamps source attribution immutably without mutating caller messages", () => {
    // Arrange
    const original = createTextMessage("user", "Original", {
      additionalProperties: { traceId: "t-1" },
    });

    // Act
    const stamped = withAgentRequestMessageSource(original, "aiContextProvider", "MemoryProvider");

    // Assert
    expect(getAgentRequestMessageSourceType(original)).toBe("external");
    expect(getAgentRequestMessageSourceId(original)).toBeUndefined();
    expect(getAgentRequestMessageSourceType(stamped)).toBe("aiContextProvider");
    expect(getAgentRequestMessageSourceId(stamped)).toBe("MemoryProvider");
    expect(stamped.additionalProperties?.traceId).toBe("t-1");
  });
});
