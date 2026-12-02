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

/**
 * 受信した JSON-RPC メッセージの種類。id と method の両方があれば agent からの要求、
 * id だけなら応答、method だけなら通知、どちらも無ければ無視する。
 * メッセージが null だと `id` の参照で TypeError を投げる（呼び出し側の handleChunk が接続を閉じる）。
 */
export function classifyMessage(message): MessageKind {
  if (message.id === undefined) return message.method ? "notification" : "ignored";
  return message.method ? "request" : "response";
}

export type ResponseSettlement =
  | { error: ProtocolError; promptFailure: boolean }
  | { result: unknown; promptStopReason: string | null | undefined };

/**
 * JSON-RPC 応答を、保留中の要求へ渡す値へ変える。
 *
 * `promptFailure` は session/prompt の RPC エラー応答（停止確認済みの証拠になる）、
 * `promptStopReason` は session/prompt の成功応答が持つ終了理由（文字列でなければ null）。
 * session/prompt 以外の成功応答、結果がオブジェクトでない応答では undefined（証拠なし）。
 * `fallbackMessage` はエラーが message を持たないときだけ呼ぶ。
 */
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
