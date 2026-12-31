import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  DESKTOP_CONTROL_PORT,
  DESKTOP_ERROR_CODES,
  DESKTOP_GRANT_REQUEST_SCHEMA,
  DESKTOP_PERMISSIONS,
  DESKTOP_RENEWAL_SCHEMA,
  DESKTOP_VIEW_PORT,
  parseControlAccountAllowlist,
} from "./permissions";

test("permission constants define distinct view and control ports and fixed error codes", () => {
  assert.deepEqual(DESKTOP_PERMISSIONS, ["view", "control"]);
  assert.equal(DESKTOP_VIEW_PORT, 6081);
  assert.equal(DESKTOP_CONTROL_PORT, 6080);
  assert.notEqual(DESKTOP_VIEW_PORT, DESKTOP_CONTROL_PORT);
  assert.equal(DESKTOP_ERROR_CODES.unavailable, "desktop_unavailable");
});

test("grant request schema enforces strict fields, positive integer generation and explicit permission", () => {
  const accountId = randomUUID();
  const id = randomUUID();
  assert.deepEqual(
    DESKTOP_GRANT_REQUEST_SCHEMA.parse({
      accountId,
      generation: 1,
      id,
      permission: "view",
    }),
    { accountId, generation: 1, id, permission: "view" }
  );
  assert.deepEqual(
    DESKTOP_GRANT_REQUEST_SCHEMA.parse({
      accountId,
      generation: 3,
      id,
      permission: "control",
    }),
    { accountId, generation: 3, id, permission: "control" }
  );

  for (const invalid of [
    { accountId, generation: 1, id },
    { accountId, id, permission: "view" },
    { accountId, generation: 0, id, permission: "view" },
    { accountId, generation: -1, id, permission: "view" },
    { accountId, generation: 1.5, id, permission: "view" },
    { accountId, generation: "1", id, permission: "view" },
    { accountId, generation: 1, id, permission: "admin" },
    { accountId, generation: 1, id, permission: "" },
    { accountId, extra: true, generation: 1, id, permission: "view" },
  ]) {
    assert.equal(
      DESKTOP_GRANT_REQUEST_SCHEMA.safeParse(invalid).success,
      false
    );
  }
});

test("renewal schema accepts only 43-character base64url grants with no extra keys", () => {
  const grant = "a".repeat(43);
  assert.deepEqual(DESKTOP_RENEWAL_SCHEMA.parse({ grant }), { grant });
  for (const invalid of [
    {},
    { grant: "short" },
    { grant: `${grant}x` },
    { grant: `${"a".repeat(42)}!` },
    { grant, permission: "control" },
  ]) {
    assert.equal(DESKTOP_RENEWAL_SCHEMA.safeParse(invalid).success, false);
  }
});

test("control allowlist defaults empty when omitted and fails closed on non-subset or malformed entries", () => {
  const allowedA = randomUUID();
  const allowedB = randomUUID();
  const permitted = new Set([allowedA, allowedB]);

  assert.equal(parseControlAccountAllowlist(undefined, permitted).size, 0);
  assert.deepEqual(
    [...parseControlAccountAllowlist(` ${allowedA} , ${allowedB} `, permitted)],
    [allowedA, allowedB]
  );

  for (const bad of [
    "",
    "   ",
    `${allowedA},`,
    "not-a-uuid",
    randomUUID(),
    `${allowedA},${randomUUID()}`,
  ]) {
    assert.throws(() => parseControlAccountAllowlist(bad, permitted));
  }
});
