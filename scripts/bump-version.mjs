#!/usr/bin/env node
import process from "node:process";
import { runBumpVersion } from "./version-manifests.mjs";
try {
    console.log(runBumpVersion(process.argv.slice(2)));
}
catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
