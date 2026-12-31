import { Elysia, t } from "elysia";

import { ApplicationError, type ChatStreamEvent } from "@instaanalyzer/application";
import { DEFAULT_CONVERSATION_TITLE } from "@instaanalyzer/domain";
import { redactLlmSecrets } from "@instaanalyzer/infrastructure";
import { generateId, nowIso } from "@instaanalyzer/shared";

import {
  assistantSettingsSchema,
  applyLlmPermissionPresetBody,
  chatConversationDetailSchema,
  chatConversationListSchema,
  chatConversationSchema,
  chatMessageBody,
  clearHistoryResultSchema,
  createConversationBody,
  deleteResultSchema,
  errorResponses,
  llmConnectionCheckSchema,
  llmPermissionSchema,
  llmPermissionsViewSchema,
  llmProviderListSchema,
  llmProviderSchema,
  presetAppliedSchema,
  saveLlmProviderBody,
  setAssistantSettingsBody,
  setLlmPermissionBody,
  updateConversationBody,
} from "../schemas";
import type { AppDependencies } from "../deps";

/**
 * The AI assistant API (ADR 0029; specs `ai-providers` / `ai-permissions` /
 * `ai-tools` / `ai-chat`). Loopback + token-gated by the security plugin like
 * every `/api` route.
 *
 * - **Providers** (`/api/llm/providers`) — CRUD + a connection check. The API
 *   key is stored in the credential store (inside the use cases) and is NEVER
 *   echoed: the provider view reports only `keyConfigured` (spec
 *   `ai-providers`).
 * - **Permissions** (`/api/llm/permissions`) — the effective map + the raw
 *   override rows, granular per-scope sets, and presets (spec `ai-permissions`).
 * - **Chat** (`/api/llm/chat`) — conversation CRUD, the clear-history control,
 *   and the SSE streaming endpoint. The streaming endpoint owns the tool loop
 *   (inside the use case); the server-side disable flag is enforced there too.
 * - **Settings** (`/api/llm/settings`) — the server-side disable flag (design
 *   D8): when off, the widget is hidden AND the chat endpoint refuses.
 */

/** Describes an unknown error for the mid-stream SSE error event (redacted). */
function describeError(error: unknown): string {
  return redactLlmSecrets(error instanceof Error ? error.message : String(error));
}

/**
 * SSE keepalive interval (ms). A comment frame well under the server's
 * idleTimeout (Elysia's Bun adapter: 30s), so a quiet stream (the model
 * thinking, a tool running) never looks idle to any hop on the path. The
 * dashboard's SSE parser skips non-`data:` lines, so the comment is
 * transparent. Defense-in-depth alongside the per-request timeout disable.
 */
const SSE_HEARTBEAT_MS = 5_000;

/**
 * Wraps the assistant's event generator into an SSE `ReadableStream` (design
 * D7). Events are forwarded as `data: {json}\n\n` frames as they arrive; a
 * mid-stream failure closes the stream with a `done` error event (never a
 * silent hang). While the generator is quiet — the model thinking, a tool
 * running — an SSE comment frame (`: ping`) is emitted every `heartbeatMs` to
 * keep the connection warm; the dashboard's parser skips non-`data:` lines, so
 * the comment is transparent.
 *
 * `first` is the already-primed first result — the handler primes the generator
 * so pre-check failures map to HTTP errors before any response bytes are sent.
 * `heartbeatMs` is injectable so tests can observe the keepalive without
 * waiting for the production interval.
 */
export function createChatEventStream(
  first: IteratorResult<ChatStreamEvent>,
  generator: AsyncGenerator<ChatStreamEvent>,
  heartbeatMs: number,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  const stopHeartbeat = () => {
    if (heartbeat !== null) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: ChatStreamEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };
      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          stopHeartbeat(); // The stream is closed / cancelled.
        }
      }, heartbeatMs);
      try {
        if (!first.done) send(first.value);
        for (;;) {
          const result = await generator.next();
          if (result.done) break;
          send(result.value);
        }
      } catch (error) {
        try {
          send({ type: "done", usage: null, error: describeError(error) });
        } catch {
          // The stream is already gone (client disconnected) — nothing left
          // to report.
        }
      } finally {
        stopHeartbeat();
        try {
          controller.close();
        } catch {
          // Already closed / cancelled.
        }
      }
    },
    cancel() {
      // The client disconnected — stop the keepalive promptly.
      stopHeartbeat();
    },
  });
}

const idParam = t.Object({ id: t.String() });

export function llmModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/llm" })
    // -------------------------------------------------------------------------
    // Providers (spec `ai-providers`) — keys never echoed
    // -------------------------------------------------------------------------
    .get(
      "/providers",
      async () => {
        const items = await deps.listLlmProviders.execute();
        return { items };
      },
      { response: { 200: llmProviderListSchema, ...errorResponses } },
    )
    .post(
      "/providers",
      async ({ body }) => {
        // The use case validates name / base URL / protocol / model and stores
        // any key in the credential store; the view never carries the key.
        return await deps.saveLlmProvider.execute({
          name: body.name,
          baseUrl: body.baseUrl,
          protocol: body.protocol,
          model: body.model,
          apiKey: body.apiKey,
        });
      },
      {
        body: saveLlmProviderBody,
        response: { 200: llmProviderSchema, ...errorResponses },
      },
    )
    .put(
      "/providers/:id",
      async ({ params, body }) => {
        return await deps.saveLlmProvider.execute({
          id: params.id,
          name: body.name,
          baseUrl: body.baseUrl,
          protocol: body.protocol,
          model: body.model,
          apiKey: body.apiKey,
        });
      },
      {
        params: idParam,
        body: saveLlmProviderBody,
        response: { 200: llmProviderSchema, ...errorResponses },
      },
    )
    .delete(
      "/providers/:id",
      async ({ params }) => {
        await deps.deleteLlmProvider.execute(params.id);
        return { deleted: true };
      },
      { params: idParam, response: { 200: deleteResultSchema, ...errorResponses } },
    )
    .post(
      "/providers/:id/check",
      async ({ params }) => {
        // A minimal completion through the provider's protocol; reports success
        // or a specific (redacted) failure reason.
        return await deps.checkLlmProviderConnection.execute(params.id);
      },
      { params: idParam, response: { 200: llmConnectionCheckSchema, ...errorResponses } },
    )
    // -------------------------------------------------------------------------
    // Permissions (spec `ai-permissions`) — effective map + granular + presets
    // -------------------------------------------------------------------------
    .get(
      "/permissions",
      async ({ query }) => {
        // The effective map resolves for the requested interaction (surface /
        // provider layer); absent = the global layer.
        return await deps.getLlmPermissions.execute({
          surface: query.surface ?? null,
          providerId: query.providerId ?? null,
        });
      },
      {
        query: t.Object({
          surface: t.Optional(t.String()),
          providerId: t.Optional(t.String()),
        }),
        response: { 200: llmPermissionsViewSchema, ...errorResponses },
      },
    )
    .post(
      "/permissions",
      async ({ body }) => {
        // One override row; the use case enforces the layer invariant (at most
        // one of surface / providerId) and the scope catalog.
        return await deps.setLlmPermission.execute({
          surface: body.surface,
          providerId: body.providerId,
          scope: body.scope,
          granted: body.granted,
        });
      },
      {
        body: setLlmPermissionBody,
        response: { 200: llmPermissionSchema, ...errorResponses },
      },
    )
    .post(
      "/permissions/preset",
      async ({ body }) => {
        await deps.applyLlmPermissionPreset.execute({
          preset: body.preset,
          surface: body.surface,
          providerId: body.providerId,
        });
        return { applied: true };
      },
      {
        body: applyLlmPermissionPresetBody,
        response: { 200: presetAppliedSchema, ...errorResponses },
      },
    )
    .delete(
      "/permissions/:id",
      async ({ params }) => {
        await deps.deleteLlmPermission.execute(params.id);
        return { deleted: true };
      },
      { params: idParam, response: { 200: deleteResultSchema, ...errorResponses } },
    )
    // -------------------------------------------------------------------------
    // Chat conversations (spec `ai-chat`) — CRUD + clear history
    // -------------------------------------------------------------------------
    .get(
      "/chat/conversations",
      async ({ query }) => {
        const items = await deps.chatRepository.listConversations(query.limit);
        return { items };
      },
      {
        query: t.Object({ limit: t.Optional(t.Numeric({ minimum: 1 })) }),
        response: { 200: chatConversationListSchema, ...errorResponses },
      },
    )
    .post(
      "/chat/conversations",
      async ({ body }) => {
        // Validate the provider before insert — the FK would otherwise surface
        // a raw constraint violation (a clean 404 instead of a 500).
        const provider = await deps.llmProviders.getById(body.providerId);
        if (provider === null) throw ApplicationError.llmProviderNotFound(body.providerId);
        // The account context is optional; validate it when given.
        if (body.accountId !== undefined && body.accountId !== null) {
          await deps.getAccount.execute(body.accountId);
        }
        const now = nowIso();
        return await deps.chatRepository.createConversation({
          id: generateId(),
          providerId: body.providerId,
          accountId: body.accountId ?? null,
          title: body.title ?? DEFAULT_CONVERSATION_TITLE,
          createdAt: now,
          updatedAt: now,
        });
      },
      {
        body: createConversationBody,
        response: { 200: chatConversationSchema, ...errorResponses },
      },
    )
    .get(
      "/chat/conversations/:id",
      async ({ params }) => {
        const conversation = await deps.chatRepository.getConversation(params.id);
        if (conversation === null) {
          throw ApplicationError.chatConversationNotFound(params.id);
        }
        const messages = await deps.chatRepository.listMessages(params.id);
        // The domain messages carry `readonly` arrays; the response schema
        // describes mutable ones — copy the tool-call arrays so the shapes
        // line up (the data is identical; only the type-level mutability).
        return {
          conversation,
          messages: messages.map((message) => ({
            ...message,
            toolCalls:
              message.toolCalls === null
                ? null
                : message.toolCalls.map((call) => ({ ...call })),
          })),
        };
      },
      {
        params: idParam,
        response: { 200: chatConversationDetailSchema, ...errorResponses },
      },
    )
    .patch(
      "/chat/conversations/:id",
      async ({ params, body }) => {
        const existing = await deps.chatRepository.getConversation(params.id);
        if (existing === null) {
          throw ApplicationError.chatConversationNotFound(params.id);
        }
        let providerId = existing.providerId;
        if (body.providerId !== undefined) {
          if (body.providerId !== null) {
            const provider = await deps.llmProviders.getById(body.providerId);
            if (provider === null) throw ApplicationError.llmProviderNotFound(body.providerId);
          }
          providerId = body.providerId;
        }
        let accountId = existing.accountId;
        if (body.accountId !== undefined) {
          if (body.accountId !== null) {
            await deps.getAccount.execute(body.accountId);
          }
          accountId = body.accountId;
        }
        return await deps.chatRepository.updateConversation({
          ...existing,
          title: body.title ?? existing.title,
          providerId,
          accountId,
          updatedAt: nowIso(),
        });
      },
      {
        params: idParam,
        body: updateConversationBody,
        response: { 200: chatConversationSchema, ...errorResponses },
      },
    )
    .delete(
      "/chat/conversations/:id",
      async ({ params }) => {
        const existing = await deps.chatRepository.getConversation(params.id);
        if (existing === null) {
          throw ApplicationError.chatConversationNotFound(params.id);
        }
        await deps.chatRepository.deleteConversation(params.id);
        return { deleted: true };
      },
      { params: idParam, response: { 200: deleteResultSchema, ...errorResponses } },
    )
    .delete(
      "/chat/history",
      async () => {
        // The clear-history control removes ALL conversations + messages
        // (spec `ai-chat`). Report how many went.
        const before = await deps.chatRepository.listConversations();
        await deps.chatRepository.clearHistory();
        return { deleted: before.length };
      },
      { response: { 200: clearHistoryResultSchema, ...errorResponses } },
    )
    // -------------------------------------------------------------------------
    // Streaming chat (design D7) — SSE; the tool loop lives in the use case
    // -------------------------------------------------------------------------
    .post(
      "/chat/conversations/:id/messages",
      async ({ params, body, request, server }) => {
        // The server's idleTimeout applies while a response is streaming: a
        // quiet SSE stream — the model thinking, a tool running — would be torn
        // down mid-response (ERR_INCOMPLETE_CHUNKED_ENCODING). Elysia's Bun
        // adapter sets idleTimeout to 30s (over Bun's 10s default). Disable the
        // idle timeout for THIS request only (0 = no timeout); every other
        // request keeps the default. `server` is null when the app is driven
        // without a bound server (tests), where there is no timeout.
        server?.timeout(request, 0);
        const generator = deps.chatWithAssistant.execute({
          conversationId: params.id,
          message: body.message,
        });
        // Prime the generator: run the pre-checks (disable flag, conversation,
        // provider) and produce the first event. A pre-check failure throws
        // HERE — before any response bytes are sent — so the error plugin maps
        // it to a proper status (409 disabled / 404 not found / 409 provider
        // required) instead of a 200 stream that can only carry an error event.
        const first = await generator.next();
        // Pre-checks passed — stream the events as SSE (design D7). The helper
        // forwards deltas as they arrive, emits a keepalive comment while the
        // stream is quiet, and closes with an error event on a mid-stream
        // failure (never a silent hang).
        const stream = createChatEventStream(first, generator, SSE_HEARTBEAT_MS);
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
          },
        });
      },
      {
        params: idParam,
        body: chatMessageBody,
        // No 200 response schema: the success body is an SSE stream, not JSON.
        // Only the error envelope is declared (the pre-check failures above).
        response: { ...errorResponses },
      },
    )
    // -------------------------------------------------------------------------
    // Settings (design D8) — the server-side disable flag
    // -------------------------------------------------------------------------
    .get(
      "/settings",
      async () => {
        return { enabled: await deps.assistantSettings.getEnabled() };
      },
      { response: { 200: assistantSettingsSchema, ...errorResponses } },
    )
    .put(
      "/settings",
      async ({ body }) => {
        await deps.assistantSettings.setEnabled(body.enabled);
        return { enabled: body.enabled };
      },
      {
        body: setAssistantSettingsBody,
        response: { 200: assistantSettingsSchema, ...errorResponses },
      },
    );
}