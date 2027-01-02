export function createProtocolError(message, data) {
    const error = new Error(message);
    error.data = data;
    if (data?.code !== undefined) {
        error.rpcCode = data.code;
    }
    return error;
}
export function classifyMessage(message) {
    if (message.id === undefined)
        return message.method ? "notification" : "ignored";
    return message.method ? "request" : "response";
}
export function settleResponse(message, method, fallbackMessage) {
    if (message.error) {
        const error = createProtocolError(message.error.message ?? fallbackMessage(), message.error);
        error.rpcResponseReceived = true;
        return { error, promptFailure: method === "session/prompt" };
    }
    const result = message.result ?? {};
    const promptResult = method === "session/prompt" && result && typeof result === "object" && !Array.isArray(result);
    return { result, promptStopReason: promptResult ? (typeof result.stopReason === "string" ? result.stopReason : null) : undefined };
}
