export type ProtocolError = Error & { data?: unknown; rpcCode?: number; rpcResponseReceived?: boolean };

export function createProtocolError(message, data?: { code?: number; [key: string]: unknown }) {
  const error = new Error(message) as ProtocolError;
  error.data = data;
  if (data?.code !== undefined) {
    error.rpcCode = data.code;
  }
  return error;
}

export type MessageKind = "request" | "response" | "notification" | "ignored";

export function classifyMessage(message): MessageKind {
  if (message.id === undefined) return message.method ? "notification" : "ignored";
  return message.method ? "request" : "response";
}

export type ResponseSettlement =
  | { error: ProtocolError; promptFailure: boolean }
  | { result: unknown; promptStopReason: string | null | undefined };

export function settleResponse(message, method: string, fallbackMessage: () => string): ResponseSettlement {
  if (message.error) {
    const error = createProtocolError(message.error.message ?? fallbackMessage(), message.error);
    error.rpcResponseReceived = true;
    return { error, promptFailure: method === "session/prompt" };
  }
  const result = message.result ?? {};
  const promptResult = method === "session/prompt" && result && typeof result === "object" && !Array.isArray(result);
  return { result, promptStopReason: promptResult ? (typeof result.stopReason === "string" ? result.stopReason : null) : undefined };
}
