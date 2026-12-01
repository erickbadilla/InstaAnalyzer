import { Elysia, t } from "elysia";

import { accountIdParam, accountSchema, errorResponses } from "../schemas";
import type { AppDependencies } from "../deps";

const createAccountBody = t.Object({
  displayName: t.String({ minLength: 1, maxLength: 64 }),
  instagramUsername: t.Optional(t.Union([t.String({ maxLength: 30 }), t.Null()])),
  isPrivate: t.Optional(t.Union([t.Boolean(), t.Null()])),
});

const updateAccountBody = t.Object({
  displayName: t.Optional(t.String({ minLength: 1, maxLength: 64 })),
  instagramUsername: t.Optional(t.Union([t.String({ maxLength: 30 }), t.Null()])),
  isPrivate: t.Optional(t.Union([t.Boolean(), t.Null()])),
});

const deleteAccountQuery = t.Object({
  force: t.Optional(t.Boolean()),
});

export function accountsModule(deps: AppDependencies) {
  return new Elysia({ prefix: "/api/accounts" })
    .get("/", () => deps.listAccounts.execute(), {
      response: { 200: t.Array(accountSchema), ...errorResponses },
    })
    .post(
      "/",
      async ({ body, set }) => {
        const account = await deps.createAccount.execute({
          displayName: body.displayName,
          instagramUsername: body.instagramUsername ?? null,
          ...(body.isPrivate !== undefined ? { isPrivate: body.isPrivate } : {}),
        });
        set.status = 201;
        return account;
      },
      {
        body: createAccountBody,
        response: { 200: accountSchema, 201: accountSchema, ...errorResponses },
      },
    )
    .get("/:id", ({ params }) => deps.getAccount.execute(params.id), {
      params: accountIdParam,
      response: { 200: accountSchema, ...errorResponses },
    })
    .patch(
      "/:id",
      ({ params, body }) =>
        deps.updateAccount.execute(params.id, {
          displayName: body.displayName,
          instagramUsername: body.instagramUsername,
          isPrivate: body.isPrivate,
        }),
      {
        params: accountIdParam,
        body: updateAccountBody,
        response: { 200: accountSchema, ...errorResponses },
      },
    )
    .delete(
      "/:id",
      async ({ params, query, set }) => {
        await deps.deleteAccount.execute(params.id, { force: query.force ?? false });
        set.status = 204;
      },
      {
        params: accountIdParam,
        query: deleteAccountQuery,
        response: { ...errorResponses },
      },
    );
}
