import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function createBoundary(content: string): string {
  let boundary: string;
  do boundary = randomBytes(8).toString("hex");
  while (content.includes(boundary));
  return boundary;
}

export function loadPromptTemplate(rootDir: string, name: string) {
  const promptPath = path.join(rootDir, "prompts", `${name}.md`);
  return fs.readFileSync(promptPath, "utf8").replaceAll("\r\n", "\n");
}

export function interpolateTemplate(template: string, variables: Record<string, string>) {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
    return Object.hasOwn(variables, key) ? variables[key] : "";
  });
}
