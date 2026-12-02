/**
 * 開いたクライアントで処理を実行し、必ず閉じる。
 * 所有 agent の停止が確認できなかったことを、戻り値・例外のどちらにも残す。
 * grok.mts の withGrok から切り出した（挙動は変えていない）。
 */
import { t } from "./i18n.mjs";
export async function runAndClose(client, handler) {
    let result, failure, failed = false;
    try {
        result = await handler(client);
    }
    catch (error) {
        failed = true;
        failure = error;
    }
    let closeError;
    try {
        await client.close();
    }
    catch (error) {
        closeError = error;
    }
    if (client.closeStopUnconfirmed || closeError) {
        if (failed) {
            if (failure && typeof failure === "object")
                failure.turnStopUnconfirmed = true;
            else
                failure = Object.assign(new Error(String(failure)), { turnStopUnconfirmed: true });
        }
        else if (closeError) {
            closeError.turnStopUnconfirmed = true;
        }
        else if (result && typeof result === "object") {
            result.turnStopUnconfirmed = true;
        }
        else {
            throw Object.assign(new Error(t("err.stop_unconfirmed_direct")), { turnStopUnconfirmed: true });
        }
    }
    if (failed)
        throw failure;
    if (closeError)
        throw closeError;
    return result;
}
