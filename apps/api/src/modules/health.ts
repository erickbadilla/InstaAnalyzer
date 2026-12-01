import { Elysia } from "elysia";

import { nowIso } from "@instaanalyzer/shared";

import { errorResponses, healthSchema } from "../schemas";
import type { AppDependencies } from "../deps";

export function healthModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/health", detail: { description: "Server health" } }).get(
    "/",
    () => ({
      status: "ok" as const,
      version: deps.version,
      schemaVersion: deps.schemaVersion,
      time: nowIso(),
    }),
    { response: { 200: healthSchema, ...errorResponses } },
  );
}
