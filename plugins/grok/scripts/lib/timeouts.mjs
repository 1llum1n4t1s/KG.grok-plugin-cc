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
