/** 終了待ち。期限が来たら undefined で解決する。期限のタイマーは unref せず、使い終えたら必ず解除する。 */
export async function waitForExitWithTimeout(exitPromise, timeoutMs) {
    let timer;
    try {
        return await Promise.race([
            exitPromise,
            new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); })
        ]);
    }
    finally {
        clearTimeout(timer);
    }
}
/** 期限までに settle しなければ、`makeError()` の値で reject する。settle 後は期限のタイマーを解除する。 */
export function rejectAfter(promise, ms, makeError) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(makeError()), ms);
        promise.then((value) => {
            clearTimeout(timer);
            resolve(value);
        }, (error) => {
            clearTimeout(timer);
            reject(error);
        });
    });
}
