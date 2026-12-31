import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  canControlDesktopAccount,
  DESKTOP_CONTROL_PORT,
  DESKTOP_ERROR_CODES,
  DESKTOP_GRANT_REQUEST_SCHEMA,
  DESKTOP_PERMISSIONS,
  DESKTOP_RENEWAL_SCHEMA,
  DESKTOP_VIEW_PORT,
  isDesktopPermission,
  isDesktopPermissionAuthorized,
  type Permission,
  parseControlAccountAllowlist,
  previewPortForPermission,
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

test("permission guard fails closed on missing, invalid, unsubscribed or unauthorized control grants", () => {
  const accountId = randomUUID();
  const otherAccountId = randomUUID();
  const allowAccount = (id: string) => id === accountId;

  assert.equal(isDesktopPermission("view"), true);
  assert.equal(isDesktopPermission("control"), true);
  for (const invalid of [undefined, null, "", "VIEW", "Control", "write", 1]) {
    assert.equal(isDesktopPermission(invalid), false);
  }

  assert.equal(canControlDesktopAccount(accountId), false);
  assert.equal(canControlDesktopAccount(accountId, allowAccount), true);
  assert.equal(canControlDesktopAccount(otherAccountId, allowAccount), false);
  assert.equal(
    canControlDesktopAccount("not-a-uuid", () => true),
    false
  );

  assert.equal(
    isDesktopPermissionAuthorized({
      accountId,
      permission: "view",
      subscribed: true,
    }),
    true
  );
  assert.equal(
    isDesktopPermissionAuthorized({
      accountId,
      permission: "control",
      subscribed: true,
    }),
    false
  );
  assert.equal(
    isDesktopPermissionAuthorized({
      accountId,
      canControl: allowAccount,
      permission: "control",
      subscribed: true,
    }),
    true
  );
  assert.equal(
    isDesktopPermissionAuthorized({
      accountId: otherAccountId,
      canControl: allowAccount,
      permission: "control",
      subscribed: true,
    }),
    false
  );
  assert.equal(
    isDesktopPermissionAuthorized({
      accountId,
      canControl: allowAccount,
      permission: "control",
      subscribed: false,
    }),
    false
  );
  assert.equal(
    isDesktopPermissionAuthorized({
      accountId,
      canControl: allowAccount,
      permission: "view",
      subscribed: false,
    }),
    false
  );
  assert.equal(
    isDesktopPermissionAuthorized({
      accountId: "not-a-uuid",
      canControl: () => true,
      permission: "view",
      subscribed: true,
    }),
    false
  );
  assert.equal(
    isDesktopPermissionAuthorized({
      accountId,
      canControl: allowAccount,
      permission: "invalid",
      subscribed: true,
    }),
    false
  );
});

test("preview port selection binds view to 6081, control to 6080 and rejects unsupported values", () => {
  assert.equal(previewPortForPermission("view"), DESKTOP_VIEW_PORT);
  assert.equal(previewPortForPermission("control"), DESKTOP_CONTROL_PORT);
  assert.throws(() =>
    previewPortForPermission("unknown" as unknown as Permission)
  );
});
