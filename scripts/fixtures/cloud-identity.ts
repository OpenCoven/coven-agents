// Disposable public-client simulator. No persistence, remote JWKS, provider SDK
// or configuration from the application's environment.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";
import {
  createWorkOSAccessTokenVerifier,
  fetchVerifiedWorkOSUser,
  WORKOS_ISSUER,
} from "@/lib/auth/workos-access-token";
import { workOSSessionExpiry } from "@/lib/desktop/access";

const clientId = "client_test";
const config = { apiKey: "local-only", clientId };
const nonce = () => randomBytes(32).toString("base64url");
const pkce = z.string().regex(/^[\w-]{43}$/u);
const authorization = z.object({
  client_id: z.literal(clientId),
  code_challenge: pkce,
  code_challenge_method: z.literal("S256"),
  provider: z.literal("authkit"),
  redirect_uri: z
    .string()
    .regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/callback$/u),
  response_type: z.literal("code"),
  state: pkce,
});
const exchange = z.discriminatedUnion("grant_type", [
  z.strictObject({
    client_id: z.literal(clientId),
    code: pkce,
    code_verifier: pkce,
    grant_type: z.literal("authorization_code"),
  }),
  z.strictObject({
    client_id: z.literal(clientId),
    grant_type: z.literal("refresh_token"),
    refresh_token: pkce,
  }),
]);

export const subscriber = {
  account: randomUUID(),
  email: "alice@example.invalid",
  id: "user_A",
};
const guest = {
  account: randomUUID(),
  email: "bob@example.invalid",
  id: "user_B",
};
export const second = {
  account: randomUUID(),
  email: "cara@example.invalid",
  id: "user_C",
};
export const revoked = {
  account: randomUUID(),
  email: "drew@example.invalid",
  id: "user_D",
};
const roles = { guest, revoked, second, subscriber };
export const users = Object.values(roles);

type Session = { id: string; user: typeof subscriber; refresh: string };
type Attempt = z.infer<typeof authorization> & { until: number };

async function body(req: IncomingMessage, type: string) {
  if (req.headers["content-type"]?.split(";")[0] !== type) {
    throw new Error("Unexpected media type");
  }
  let value = "";
  for await (const chunk of req) {
    value += chunk.toString();
    if (value.length > 4096) {
      throw new Error("Request too large");
    }
  }
  return value;
}

function take<T extends { until: number }>(items: Map<string, T>, key: string) {
  const item = items.get(key);
  items.delete(key);
  if (!item || item.until <= Date.now()) {
    throw new Error("Attempt expired");
  }
  return item;
}

export async function localIdentity(until: number, browserKey: string) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const attempts = new Map<string, Attempt>();
  const codes = new Map<
    string,
    { user: typeof subscriber; challenge: string; until: number }
  >();
  const sessions = new Map<string, Session>();
  const stats = { logouts: 0, refreshes: 0, signins: 0 };

  function begin(url: URL, res: ServerResponse) {
    const params = authorization.parse(Object.fromEntries(url.searchParams));
    const redirect = new URL(params.redirect_uri);
    if (Number(redirect.port) < 1024 || attempts.size >= 128) {
      throw new Error("Invalid request");
    }
    const ticket = nonce();
    attempts.set(ticket, { ...params, until: Date.now() + 180_000 });
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(`<!doctype html><title>Local desktop qualification</title>
      <h1>Choose a test account</h1>
      <form method="post" action="/user_management/authorize">
      <input type="hidden" name="ticket" value="${ticket}">
      <button name="role" value="subscriber">Subscriber</button>
      <button name="role" value="guest">Guest</button>
      <button name="role" value="second">Second</button>
      <button name="role" value="revoked">Revoked</button>
      <button name="role" value="decline">Decline</button></form>`);
  }

  async function choose(req: IncomingMessage, res: ServerResponse) {
    const form = new URLSearchParams(
      await body(req, "application/x-www-form-urlencoded")
    );
    const attempt = take(attempts, form.get("ticket") ?? "");
    const redirect = new URL(attempt.redirect_uri);
    redirect.searchParams.set("state", attempt.state);
    const role = z
      .enum(["guest", "subscriber", "second", "revoked", "decline"])
      .parse(form.get("role"));
    if (role === "decline") {
      redirect.searchParams.set("error", "access_denied");
    } else {
      const code = nonce();
      codes.set(code, {
        challenge: attempt.code_challenge,
        until: Date.now() + 60_000,
        user: roles[role],
      });
      redirect.searchParams.set("code", code);
    }
    res.writeHead(303, { Location: redirect.href }).end();
  }

  function session(params: z.infer<typeof exchange>): Session {
    if (params.grant_type === "refresh_token") {
      const current = [...sessions.values()].find(
        (s) => s.refresh === params.refresh_token
      );
      if (!current) {
        throw new Error("Invalid refresh");
      }
      current.refresh = nonce();
      stats.refreshes += 1;
      return current;
    }
    const code = take(codes, params.code);
    if (
      createHash("sha256").update(params.code_verifier).digest("base64url") !==
        code.challenge ||
      sessions.size >= 128
    ) {
      throw new Error("Invalid exchange");
    }
    const created = {
      id: `session_${randomBytes(24).toString("hex")}`,
      refresh: nonce(),
      user: code.user,
    };
    sessions.set(created.id, created);
    stats.signins += 1;
    return created;
  }

  async function authenticate(req: IncomingMessage, res: ServerResponse) {
    const input = exchange.parse(
      JSON.parse(await body(req, "application/json"))
    );
    const { id, user, refresh } = session(input);
    const token = await new SignJWT({ client_id: clientId, sid: id })
      .setIssuer(`${WORKOS_ISSUER}/user_management/${clientId}`)
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime("240s")
      .setProtectedHeader({ alg: "RS256" })
      .sign(privateKey);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        access_token: token,
        refresh_token: refresh,
        user: { email: user.email, id: user.id },
      })
    );
  }

  return {
    async handle(req: IncomingMessage, res: ServerResponse) {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
      );
      res.setHeader("Referrer-Policy", "no-referrer");
      const url = new URL(req.url ?? "/", "https://127.0.0.1");
      switch (`${req.method} ${url.pathname}`) {
        case "GET /user_management/authorize":
          if (req.headers["x-qualification"] !== browserKey) {
            res.writeHead(403).end();
            return;
          }
          return begin(url, res);
        case "POST /user_management/authorize":
          await choose(req, res);
          return;
        case "POST /user_management/authenticate":
          return authenticate(req, res);
        case "GET /user_management/sessions/logout":
          if (sessions.delete(url.searchParams.get("session_id") ?? "")) {
            stats.logouts += 1;
          }
          res.end("Signed out");
          return;
        default:
          res.writeHead(404).end();
      }
    },
    revoke: () => sessions.clear(),
    sessionExpiry: (userId: string, sessionId: string) =>
      workOSSessionExpiry(config.apiKey, userId, sessionId, () => {
        const s = sessions.get(sessionId);
        return Promise.resolve(
          Response.json({
            data: s
              ? [
                  {
                    expires_at: new Date(until).toISOString(),
                    id: s.id,
                    status: "active",
                    user_id: s.user.id,
                  },
                ]
              : [],
          })
        );
      }),
    stats,
    user: (id: string) =>
      fetchVerifiedWorkOSUser(id, config, () => {
        const user = users.find((item) => item.id === id);
        return Promise.resolve(
          user
            ? Response.json({ email: user.email, email_verified: true, id })
            : new Response(null, { status: 404 })
        );
      }),
    verify: createWorkOSAccessTokenVerifier(config, {
      issuerMode: "client",
      keys: createLocalJWKSet({ keys: [await exportJWK(publicKey)] }),
    }),
  };
}
