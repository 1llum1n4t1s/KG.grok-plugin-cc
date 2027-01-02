import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
export function createBoundary(content) {
    let boundary;
    do
        boundary = randomBytes(8).toString("hex");
    while (content.includes(boundary));
    return boundary;
}
export function loadPromptTemplate(rootDir, name) {
    const promptPath = path.join(rootDir, "prompts", `${name}.md`);
    return fs.readFileSync(promptPath, "utf8").replaceAll("\r\n", "\n");
}
export function interpolateTemplate(template, variables) {
    return template.replace(/\{\{([A-Z_]+)\}\}/g, (_, key) => {
        return Object.hasOwn(variables, key) ? variables[key] : "";
    });
}
