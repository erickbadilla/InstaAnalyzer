#!/usr/bin/env bun
/**
 * InstaAnalyzer — command line interface.
 *
 *   bun start [--port N] [--no-browser]
 *   bun status
 *   bun doctor
 *   bun data export <file.json> | data delete --yes
 *   bun browser reset <account> [--yes]
 *   bun version | help
 */

import { APP_VERSION } from "./version";
import { browserCommand } from "./commands/browser";
import { dataCommand } from "./commands/data";
import { doctorCommand } from "./commands/doctor";
import { startCommand } from "./commands/start";
import { statusCommand } from "./commands/status";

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

function help(): void {
  console.log(`InstaAnalyzer v${APP_VERSION}

A local-first tool for Instagram follower analytics and privacy.
Everything stays on your machine; the browser you control performs
every action Instagram requires you to perform yourself.

Usage:
  bun start [--port <port>] [--no-browser]   Start the app (server + dashboard)
  bun status                                 Show whether the server is running
  bun doctor                                 Check the local environment
  bun data export <file.json>                Export all local data as JSON
  bun data delete --yes                      Delete all local data
  bun browser reset <account> [--yes]        Delete an account's browser profile
  bun version                                Print the version
  bun help                                   This help

Environment:
  IGPM_PORT      Port for the local server (default 4321)
  IGPM_DATA_DIR  Override the data directory (default: platform location)
  NO_COLOR       Disable colored output`);
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);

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
        console.error("usage: bun data <export <file.json> | delete --yes>");
        return 1;
      }
      return dataCommand(sub, args, flags);
    }
    case "browser": {
      const [sub, ...args] = rest;
      const { flags } = parseFlags(args, ["yes"]);
      if (!sub) {
        console.error("usage: bun browser reset <account> [--yes]");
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
      help();
      return 0;
    default:
      console.error(`Unknown command: ${command}\n\nRun "bun help" for usage.`);
      return 1;
  }
}

void main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error("Unexpected error:", error);
    process.exitCode = 1;
  });
