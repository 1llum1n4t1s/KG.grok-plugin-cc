export const STOP_REQUEST_EVENT = "grok-plugin-stop";
let requested = false;
export function requestStop() {
    requested = true;
    process.emit(STOP_REQUEST_EVENT);
}
export function isStopRequested() {
    return requested;
}
