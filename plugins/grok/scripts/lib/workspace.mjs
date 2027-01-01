import fs from "node:fs";
import { ensureGitRepository } from "./git.mjs";
/** ジョブの記録と設定を分ける単位。Git リポジトリならその根、そうでなければ実行した場所。 */
export function resolveWorkspaceRoot(cwd) {
    let root = cwd;
    try {
        root = ensureGitRepository(cwd);
    }
    catch {
        // Git 管理外や Git の失敗でも、記録の単位は決める。失敗の説明は差分を集める処理に任せる。
    }
    try {
        return fs.realpathSync.native(root);
    }
    catch {
        return root;
    }
}
