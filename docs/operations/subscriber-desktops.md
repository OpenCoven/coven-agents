# Subscriber desktops for Chat

Chat can view and control an existing private Daytona desktop through one dedicated Node process. The gateway is off by default. It runs separately from the Next.js site, including when that site runs on Vercel. The browser console's `RUNNER_LIVE_VIEW` flag has no effect here. The gateway never provisions, starts, resets, relabels or deletes a sandbox. It does not launch the desktop. Existing compute and network usage can still cost money.

## Prepare an isolated deployment

1. Choose an approved HTTPS origin for the gateway. Configure the Chat client to use that origin and the same WorkOS application as the service. Register the exact native PKCE redirect URI and sign-out destination with WorkOS. Never distribute the WorkOS API key to Chat. Sign in to the web app first so the subscriber has a verified local account. Billing stays at the web app's `/account` page.
2. Use a private, already-running sandbox attached to the subscriber's agent. Interactive access is allowed only after the runner has recorded an unrestricted workload. Never edit the trust field to enable access. Clean, restricted and unknown trust states fail closed. Verify that the runner owns it, the recorded ID and generation are current, and the image already serves a running binary noVNC WebSocket at `/websockify` on port 6080. The normal runner snapshot is headless. Missing or inactive computer use makes the desktop unavailable. Do not enable this path for an image that requires a shared VNC password or for a desktop carrying operator credentials. A grant allows interactive control and access to the entire unredacted screen, including anything displayed by a concurrent run. View-only mode is a client choice.
3. On a trusted host, install the locked workspace with `corepack pnpm install --frozen-lockfile`, including the TypeScript launcher. Supply the gateway environment through the process supervisor. Use `POSTGRES_URL` for the application database with read access to the User and RunnerAgent tables, `WORKOS_AUTH_ENABLED=1`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, and the runner's validated Daytona settings including `DAYTONA_API_KEY`, `DAYTONA_API_URL`, `DAYTONA_TARGET` and `DAYTONA_SNAPSHOT`. Use least-privilege provider access. Do not copy billing, operator or harness credentials.
4. Verify the [WorkOS session token issuer](https://workos.com/docs/reference/authkit/session-tokens). The desktop default `DESKTOP_WORKOS_ISSUER_MODE=client` accepts exactly `https://api.workos.com/user_management/<clientId>` for the configured application. Set `DESKTOP_WORKOS_ISSUER_MODE=legacy` only for a confirmed legacy environment using `https://api.workos.com`. Both modes require the matching signed client ID. Alternate issuers are unsupported. Set `DESKTOP_ENABLED=1` and `DESKTOP_ACCOUNT_IDS` to a comma-separated list of local account UUIDs. Empty or malformed lists prevent startup. Set `DESKTOP_PREVIEW_DOMAIN` to the exact trusted signed preview DNS suffix, default `proxy.daytona.work`. A preview must use HTTPS and one port-prefixed label directly under that domain. Redirects are refused. The service uses [Daytona signed previews](https://www.daytona.io/docs/en/preview/) and requests [no activity extension](https://www.daytona.io/docs/en/custom-preview-proxy/) on the upstream WebSocket.
5. Start one instance with `corepack pnpm desktop:gateway`. It binds only to `127.0.0.1:3047`. Keep all three endpoints on this one instance. Grants exist only in memory, so parallel processes or load balancing can make redemption fail. A restart terminates every connection and discards all grants.
6. Terminate TLS on the same trusted host. Preserve the Authorization and WebSocket upgrade headers. Reject cleartext and disable caching, access logging, request tracing and header or frame capture. Limit connections and requests per IP before any upstream calls. Expose only the desktop routes on a dedicated hostname. The following nginx fragment assumes an existing TLS server. Put the map and zones in the HTTP context and the location in that server.

```nginx
map $http_upgrade $desktop_connection {
    default upgrade;
    '' close;
}
limit_req_zone $binary_remote_addr zone=desktop_requests:10m rate=2r/s;
limit_conn_zone $binary_remote_addr zone=desktop_connections:10m;

location ~ ^/api/desktop/(machines|grant|stream)$ {
    access_log off;
    client_max_body_size 512;
    limit_req zone=desktop_requests burst=6 nodelay;
    limit_conn desktop_connections 8;
    proxy_cache off;
    proxy_buffering off;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $desktop_connection;
    proxy_set_header Authorization $http_authorization;
    proxy_set_header Cookie "";
    proxy_read_timeout 360s;
    proxy_pass http://127.0.0.1:3047;
}
```

## Protocol and revocation

- `GET /api/desktop/machines` takes a WorkOS access token in the Bearer header. The gateway validates the signed JWT, checks the [live WorkOS session](https://workos.com/docs/reference/authkit/session), resolves the verified email to exactly one verified local account and enforces the rollout list. Only the first 100 active sessions are considered. A missing session fails closed. A permitted account without a current subscription receives `subscribed: false` and no machines. Campaign minutes alone do not qualify.
- A successful response contains `accountId`, `email`, `subscribed` and `machines`. Each machine has a local agent `id`, display `name` and `status` of `ready`, `sleeping`, `starting` or `unavailable`. A sleeping desktop must be made ready separately. The ready state reports a started eligible sandbox. The gateway avoids Toolbox probes during inventory and revalidation because they can reset inactivity. Only the first explicit stream connection asks the [Daytona VNC service](https://www.daytona.io/docs/en/vnc-access/) for its status. A headless or inactive desktop will fail that connection. The gateway checks private status, exact provider ID, deterministic name, tenant and agent labels, credential boundary and sandbox generation before it contacts computer use.
- `POST /api/desktop/grant` takes the same Bearer authentication and a JSON body with exactly `accountId` and `id`. The server independently resolves both. A successful reply contains a random `grant` and an ISO `expiresAt` for redemption within 30 seconds. Only 512 outstanding grants can be held at once.
- `WSS /api/desktop/stream` consumes the grant once in the Bearer header. Client and server exchange binary RFB messages. The only client text message allowed is JSON with exactly one `grant` property, obtained via another authenticated POST. Renew before 180 seconds or 60 seconds before token expiry, whichever comes first. Refresh the WorkOS token before renewing if needed. Renewal requires the same WorkOS user and session, local account, verified email, authentication version, agent, sandbox and generation. The stream never receives a provider preview address.
- A lease lasts at most five minutes and ends earlier at access token, session or subscription expiry. The gateway rechecks authority and desktop ownership every ten seconds. Any failure closes both sockets. A stalled check cannot extend authorization beyond twenty seconds from the start of the last check. This includes the initial authorization and preview lookup. The native client should disconnect immediately on sign-out and end its WorkOS session. A local authentication version bump invalidates pending grants and existing streams. For complete lockout, revoke the WorkOS session or remove the account from the rollout and restart the process.
- Missing or expired authentication returns HTTP 401. Ineligible accounts and machine refusals return 403. Provider and account lookup outages fail closed. Grant exhaustion returns 429. Never put tokens or grants in URLs or include raw error details in evidence.

## Verify and roll back

Run `corepack pnpm exec tsx --conditions=react-server --test lib/desktop/gateway.test.ts` for local checks. These use generated signing keys and loopback sockets. They do not certify live WorkOS, TLS, billing, Daytona or an installed Chat build.

For an authorized staging rehearsal, record the exact gateway and Chat revisions. Use two isolated subscribers and an approved existing desktop. Confirm each account sees only its own machines, reject the other account's ID, reject a reused grant, verify real pixels and explicit input, observe renewal, then verify stream termination on WorkOS logout and subscription loss. Check that a sleeping sandbox remained stopped and a headless one was unavailable. Verify no raw credentials, previews or frames were captured. Record timings and sanitized outcomes only. End test sessions and remove temporary rollout access. To roll back, stop the gateway, remove the TLS route and set `DESKTOP_ENABLED=0`. This leaves the web app and existing sandboxes unchanged.

## Reproduce the native transport test

From this repository with development dependencies installed, run the following command outside production.

```sh
corepack pnpm exec tsx --conditions=react-server scripts/fixtures/subscriber-gateway.ts --loopback-fixture
```

The fixture starts two plain loopback listeners and prints only the path to a mode-0600 JSON file in a private temporary directory. It creates a short-lived local signing key and a synthetic account in memory. It never connects to WorkOS, PostgreSQL or Daytona. The upstream sends an RFB greeting and echoes binary frames. It does not simulate a framebuffer.

From the matching Chat checkout, substitute the printed path for the placeholder below. Do not print or copy the file contents.

```sh
CHAT_GATEWAY_FIXTURE=/path/to/connection.json cargo test --locked --manifest-path src-tauri/Cargo.toml --lib subscriber_gateway_loopback -- --ignored --nocapture
```

The test can revoke the session by creating an empty `revoke` file beside `connection.json`. Restart the fixture between tests. Stop it with Ctrl+C after the run. It exits after 30 minutes and removes its temporary directory on normal shutdown.
