#!/usr/bin/env node
/**
 * @fileoverview Command-line entrypoint for the FC formatter (v2 core).
 */

import { runCli } from "../src-v2/service/cli.mjs";

const exitCode = await runCli(process.argv.slice(2));
process.exit(exitCode);
