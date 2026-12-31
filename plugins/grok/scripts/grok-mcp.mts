#!/usr/bin/env bun
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runMcpServer } from "./lib/mcp-server.mjs";

runMcpServer(path.resolve(fileURLToPath(new URL("..", import.meta.url))));
