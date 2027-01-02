import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { t } from "./i18n.mjs";
import { resolveWindowsCommandOnPath } from "./process.mjs";

const HOST_WINDOWS = process.platform === "win32";

export function resolveGitCommand(env: NodeJS.ProcessEnv): string {
  if (!HOST_WINDOWS) return "git";
  const command = resolveWindowsCommandOnPath("git", env, [".exe", ".com"]);
  if (!command) throw new Error(t("err.git_not_installed"));
  return command;
}

const UNREADABLE_INDEX = path.join(os.tmpdir(), `grok-no-index-${randomUUID()}`, "index");

export function withoutIndex(): { GIT_INDEX_FILE: string } {
  return { GIT_INDEX_FILE: UNREADABLE_INDEX };
}

export const REPOSITORY_VARIABLES: readonly string[] = Object.freeze([
  "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE", "GIT_PREFIX", "GIT_ATTR_SOURCE", "GIT_GLOB_PATHSPECS", "GIT_ICASE_PATHSPECS", "GIT_NOGLOB_PATHSPECS",
  "GIT_LITERAL_PATHSPECS", "GIT_CONFIG", "GIT_DIFF_OPTS", "GIT_SHALLOW_FILE", "GIT_GRAFT_FILE", "GIT_REPLACE_REF_BASE",
  "GIT_IMPLICIT_WORK_TREE"
]);

export function withoutRepositoryVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const windows = process.platform === "win32";
  return Object.fromEntries(Object.entries(env).filter(([name]) => !REPOSITORY_VARIABLES.includes(windows ? name.toUpperCase() : name)));
}
