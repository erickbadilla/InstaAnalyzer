#!/usr/bin/env bun
/**
 * InstaAnalyzer — command line interface.
 *
 *   <app> start [--port N] [--no-browser]
 *   <app> status
 *   <app> doctor
 *   <app> data export <file.json> | data delete --yes | data cleanup-avatars
 *   <app> browser install
 *   <app> browser reset <account> [--yes]
 *   <app> version | help
 *
 * `<app>` is `bun` in a source checkout and `InstaAnalyzer` when compiled.
 */

import { APP_VERSION } from "./version";
import { cliName } from "./cli-name";
import { browserCommand } from "./commands/browser";
import { dataCommand } from "./commands/data";
import { doctorCommand } from "./commands/doctor";
import { installStartupDiagnostics, startupTrace } from "./startup-trace";
import { startCommand } from "./commands/start";
import { statusCommand } from "./commands/status";

// First statements of the entry module: if these never print (with tracing
// enabled), the process died before the module graph was evaluated — the
// failure is below the JavaScript layer, not in application code.
installStartupDiagnostics();
startupTrace("module-eval");

function parseFlags(
  args: string[],
  flagNames: string[],
): { flags: Record<string, string | undefined>; positional: string[] } {
  const flags: Record<string, string | undefined> = {};
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg?.startsWith("--")) {
      const name = arg.slice(2);
      if (flagNames.includes(name)) {
        const next = args[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          flags[name] = next;
          i++;
        } else {
          flags[name] = "true";
        }
      } else {
        positional.push(arg);
      }
    } else if (arg !== undefined) {
      positional.push(arg);
    }
  }
  return { flags, positional };
}

async function help(name: string): Promise<void> {
  console.log(`InstaAnalyzer v${APP_VERSION}

A local-first tool for Instagram follower analytics and privacy.
Everything stays on your machine; the browser you control performs
every action Instagram requires you to perform yourself.

Usage:
  ${name} start [--port <port>] [--no-browser]   Start the app (server + dashboard)
  ${name} status                                 Show whether the server is running
  ${name} doctor                                 Check the local environment
  ${name} data export <file.json>                Export all local data as JSON
  ${name} data delete --yes                      Delete all local data
  ${name} data cleanup-avatars                   Remove cached default-placeholder avatars
  ${name} browser install                        Install the Chromium browser (Playwright)
  ${name} browser reset <account> [--yes]        Delete an account's browser profile
  ${name} version                                Print the version
  ${name} help                                   This help

Environment:
  IGPM_PORT           Port for the local server (default 4321)
  IGPM_DATA_DIR       Override the data directory (default: platform location)
  IGPM_STARTUP_TRACE  Print startup stages to stderr (diagnostics)
  NO_COLOR            Disable colored output`);
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  const name = cliName();
  startupTrace(`dispatch command=${command ?? "help"}`);

  switch (command ?? "help") {
    case "start": {
      const { flags } = parseFlags(rest, ["port", "no-browser"]);
      return startCommand({
        port: flags.port !== undefined ? Number(flags.port) : undefined,
        noBrowser: flags["no-browser"] !== undefined,
      });
    }
    case "status":
      return statusCommand();
    case "doctor":
      return doctorCommand();
    case "data": {
      const [sub, ...args] = rest;
      const { flags } = parseFlags(args, ["yes"]);
      if (!sub) {
        console.error(
          `usage: ${name} data <export <file.json> | delete --yes | cleanup-avatars>`,
        );
        return 1;
      }
      return dataCommand(sub, args, flags);
    }
    case "browser": {
      const [sub, ...args] = rest;
      const { flags } = parseFlags(args, ["yes"]);
      if (!sub) {
        console.error(`usage: ${name} browser install | reset <account> [--yes]`);
        return 1;
      }
      return browserCommand(sub, args, flags);
    }
    case "version":
      console.log(APP_VERSION);
      return 0;
    case "help":
    case "--help":
    case "-h":
      await help(name);
      return 0;
    default:
      console.error(`Unknown command: ${command}\n\nRun "${name} help" for usage.`);
      return 1;
  }
}

void main()
  .then((code) => {
    startupTrace(`command-done code=${String(code)}`);
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error("Unexpected error:", error);
    process.exitCode = 1;
  });
