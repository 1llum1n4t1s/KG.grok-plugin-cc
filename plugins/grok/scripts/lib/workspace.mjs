import fs from "node:fs";
import { ensureGitRepository } from "./git.mjs";
export function resolveWorkspaceRoot(cwd) {
    let root = cwd;
    try {
        root = ensureGitRepository(cwd);
    }
    catch {
    }
    try {
        return fs.realpathSync.native(root);
    }
    catch {
        return root;
    }
}
