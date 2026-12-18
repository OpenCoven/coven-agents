# Subscriber desktops for Chat

Chat can view and control an existing private Daytona desktop through one dedicated Node process. The gateway is off by default. It runs separately from the Next.js site, including when that site runs on Vercel. The browser console's `RUNNER_LIVE_VIEW` flag has no effect here. The gateway never provisions, starts, resets, relabels or deletes a sandbox. It does not launch the desktop. Existing compute and network usage can still cost money.

## Prepare the graphical sandbox separately

Use a dedicated staging tenant, runner deployment and provider project. This procedure describes an operator deployment after authorization. Snapshot creation, starting a sandbox, running a workload, starting Computer Use and using a preview may incur charges. None belongs in health checks, client retries, automated tests or an unattended rollout.

1. Choose a fresh immutable `coven-agents-copilot-N` name with N at least 4. Generations 1 through 3 are headless. In an isolated build environment, set `DAYTONA_SNAPSHOT` and `DESKTOP_SNAPSHOT` to that same new name and supply only approved build credentials, target and runner resource settings. Use a clean checkout with no dotenv files. After separate build approval, run `corepack pnpm daytona:snapshot --desktop` exactly once. A bare snapshot command still builds the headless profile. The tool refuses to replace existing generations. Never change the production runner's snapshot for this rehearsal. A policy change there can trigger persistent workspace replacement.
2. Review [the image recipe](../../lib/runner/daytona/image.ts) and [Daytona's package requirements](https://www.daytona.io/docs/en/vnc-access/). The graphical build appends Xvfb, XFCE, x11vnc, noVNC, websockify, D-Bus, fonts and X11 libraries to the runner image with its pinned harnesses and workspace. It includes no local build context, credential environment, listener or custom entrypoint. The base tag and Debian package repositories can advance. Record the source revision and exact immutable provider snapshot for repeat use. An authorized `corepack pnpm daytona:snapshot --verify` checks active state and capacity only. A name or capacity match cannot establish graphical support.
3. Use normal runner lifecycle and workload admission to prepare a private sandbox with the approved profile. Only an existing, ready, unrestricted agent qualifies. Never edit trust, ownership labels or the database to qualify one. Keep credential staging, sandbox network restrictions, idle limits and generation fencing intact. Require a completed ordinary unrestricted run and confirmed attempt cleanup. Pause new admissions and dispatch on this isolated deployment for the entire desktop window. Do not use a shared production runner, load operator credentials or resume credential-bearing work on an interactively modified machine without following the runner's approved isolation and reset procedure.
4. An authorized operator can use [Daytona Computer Use](https://www.daytona.io/docs/en/computer-use/) on that already-running sandbox to start the graphical services separately. Confirm private binary RFB over `/websockify` on port 6080 with no shared VNC password. Validate this against the actual snapshot and proxy in staging. Do not publish raw VNC, noVNC or preview ports. Keep provider URLs out of Chat, logs and evidence. A grant exposes the entire unredacted desktop and permits input. View-only mode is a client choice.

The gateway refuses busy agents, queued or running work, nonterminal dispatch and outstanding Daytona attempt, command or session references. It repeats that check during renewal and revalidation. This is a read-only check. A concurrent dispatch can stage credentials between checks, so enforce the admission pause independently. Shared desktops and untrusted users on the gateway host are outside this deployment model.

## Prepare an isolated deployment

1. Choose an approved dedicated HTTPS origin for the gateway. Configure Chat to use that origin and the same WorkOS application as the service. Register the exact native PKCE redirect URI and sign-out destination with WorkOS. Never distribute the WorkOS API key to Chat. Sign in to the web app first so the subscriber has a verified local account. Billing stays at the web app's `/account` page.
2. On a trusted host, install Node 24 and the locked workspace with `corepack pnpm install --frozen-lockfile`, including the TypeScript launcher. Use a fresh checkout at the reviewed revision. Keep the directory read-only to the service account and free of dotenv files, debugging, telemetry and shell tracing. Supply secrets via the supervisor. Never copy the web app's complete environment. Exclude billing, operator, harness and credential-decryption keys.
3. Give a dedicated login read-only PostgreSQL access to the columns below. Set `POSTGRES_URL` to a direct PostgreSQL URI including username, hostname, database and `sslmode=verify-full`. Set short connection and server statement timeouts and disable database statement and parameter logging. Keep the role outside administrative groups and verify its effective privileges, including inherited permissions.
4. Supply `WORKOS_AUTH_ENABLED=1`, `WORKOS_CLIENT_ID` and `WORKOS_API_KEY`. Verify the [WorkOS session token issuer](https://workos.com/docs/reference/authkit/session-tokens). The default `DESKTOP_WORKOS_ISSUER_MODE=client` accepts exactly `https://api.workos.com/user_management/<clientId>` for the configured application. Set `DESKTOP_WORKOS_ISSUER_MODE=legacy` only for a confirmed legacy environment using `https://api.workos.com` with or without a trailing slash. Both modes require the matching signed client ID. Alternate issuers are unsupported.
5. Set `DESKTOP_ENABLED=1` and `DESKTOP_ACCOUNT_IDS` to a comma-separated list of permitted local account UUIDs. Empty or malformed lists prevent startup. Supply a least-privilege `DAYTONA_API_KEY` for the isolated project, `DAYTONA_API_URL=https://app.daytona.io/api`, `DAYTONA_TARGET`, `DAYTONA_SNAPSHOT`, `DESKTOP_SNAPSHOT` and `DAYTONA_DOMAIN_ALLOW_LIST`. Match the runner's policy inputs including the resource profile and, when applicable, `GITHUB_TEAMS_ENABLED` and `APP_ORIGIN`. Use the exact approved signed preview DNS suffix for `DESKTOP_PREVIEW_DOMAIN` (default `proxy.daytona.work`). A preview must use HTTPS and one port-prefixed label directly under that domain. Redirects are refused. The gateway uses [Daytona signed previews](https://www.daytona.io/docs/en/preview/) and requests [no activity extension](https://www.daytona.io/docs/en/custom-preview-proxy/) on the upstream WebSocket.
6. Run `corepack pnpm desktop:gateway --check` in the service environment. This validates local configuration without opening a listener or contacting dependencies. Start one instance with `corepack pnpm desktop:gateway` or the supervisor equivalent below. Keep all three application routes on this instance. A restart terminates all connections and discards outstanding in-memory grants.

| Read-only relation | Required columns |
| --- | --- |
| User | id, email, emailVerified, authVersion, subscribedUntil |
| RunnerAgent | id, tenant, name, status, daytonaSandboxId, sandboxGeneration, sandboxLifecycle, sandboxTrust, pinnedSandboxId, pinnedSandboxGeneration |
| RunnerRun | tenant, agentId, status, dispatchState, daytonaAttemptId, daytonaSessionId, daytonaCommandId |

### Supervisor and private probes

This example assumes systemd on Linux, a dedicated service account, a root-owned mode-0600 environment file and Node 24 installed at the stated path. Adapt paths to the host and leave ingress disabled until the checks pass.

```ini
[Unit]
Description=Chat desktop gateway
After=network-online.target
StartLimitIntervalSec=120
StartLimitBurst=3

[Service]
User=desktop-gateway
WorkingDirectory=/srv/coven-agents
EnvironmentFile=/etc/coven-agents/desktop.env
Environment=NODE_ENV=production
ExecStartPre=/usr/bin/node --import tsx --conditions=react-server scripts/desktop-gateway.ts --check
ExecStart=/usr/bin/node --import tsx --conditions=react-server scripts/desktop-gateway.ts
Restart=on-failure
RestartSec=10
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
LimitCORE=0
UMask=0077
```

The application binds to `127.0.0.1:3047`. The separate probe listener binds to `127.0.0.1:3048`. Never proxy it or use browser credentials. Send plain GETs directly from the host.

```sh
curl --noproxy '*' --max-time 3 --fail --silent --show-error http://127.0.0.1:3048/healthz
curl --noproxy '*' --max-time 3 --fail --silent --show-error http://127.0.0.1:3048/readyz
```

Health checks the process. Readiness verifies access to the exact database projections with zero-row queries and a two-second response deadline. Concurrent probes share one in-flight check. Success returns HTTP 200 and `{"ok":true}`. Timeout or database failure returns HTTP 503 and `{"ok":false}`. Keep ingress closed on failure. Check connectivity, schema and role grants, then repeat readiness. Avoid restart loops during a database outage. Neither endpoint validates live WorkOS, Daytona, subscriptions, TLS termination or graphical service availability.

### TLS ingress

Terminate TLS on the same trusted host. Preserve Authorization and [WebSocket upgrade headers](https://nginx.org/en/docs/http/websocket.html). Reject cleartext and disable caching, access logging, request tracing and header or frame capture. Configure error reporting to exclude request details, especially query strings and headers. Limit connections and requests per IP before upstream calls. Expose only the three desktop routes on a dedicated hostname. Put the map and zones below in nginx's HTTP context and both locations in its existing TLS server.

```nginx
map $http_upgrade $desktop_connection {
    default upgrade;
    '' close;
}
limit_req_zone $binary_remote_addr zone=desktop_requests:10m rate=2r/s;
limit_conn_zone $binary_remote_addr zone=desktop_connections:10m;

location / {
    access_log off;
    return 404;
}

location ~ ^/api/desktop/(machines|grant|stream)$ {
    access_log off;
    client_max_body_size 512;
    limit_req zone=desktop_requests burst=6 nodelay;
    limit_conn desktop_connections 8;
    proxy_cache off;
    proxy_next_upstream off;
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

- `GET /api/desktop/machines` takes a WorkOS access token in the Bearer header. The gateway validates the signed JWT, checks the [live WorkOS session](https://workos.com/docs/reference/authkit/session), resolves the verified email to exactly one verified local account and enforces the rollout list. The matching session must be active, unexpired, free of impersonation and without an end timestamp. Only the first 100 sessions are considered. A missing session fails closed. A permitted account without a current subscription receives `subscribed: false` and no machines. Campaign minutes alone do not qualify.
- A successful response contains `accountId`, `email`, `subscribed` and `machines`. Each machine has a local agent `id`, display `name` and `status` as described below. The gateway avoids Toolbox probes during inventory and revalidation because they can reset inactivity. Each explicit new stream connection asks the [Daytona VNC service](https://www.daytona.io/docs/en/vnc-access/) for its status. That explicit status check can affect inactivity. The gateway checks private status, exact provider ID, deterministic name, tenant and agent labels, credential boundary, sandbox generation, target, snapshot and current runner configuration identity before it contacts computer use.
- `POST /api/desktop/grant` takes the same Bearer authentication and a JSON body with exactly `accountId` and `id`. The server independently resolves both. A successful reply contains a random `grant` and an ISO `expiresAt` for redemption within 30 seconds. Only 512 outstanding grants can be held at once.
- `WSS /api/desktop/stream` consumes the grant once in the Bearer header. Client and server exchange binary RFB messages. The only client text message allowed is JSON with exactly one `grant` property, obtained via another authenticated POST. Renew before 180 seconds or 60 seconds before token expiry, whichever comes first. Refresh the WorkOS token before renewing if needed. Renewal requires the same WorkOS user and session, local account, verified email, authentication version, agent, sandbox and generation. The stream never receives a provider preview address.
- A lease lasts at most five minutes and ends earlier at access token, session or subscription expiry. The gateway rechecks authority and desktop ownership every ten seconds. Any failure closes both sockets. A stalled check cannot extend authorization beyond twenty seconds from the start of the last check. This includes the initial authorization and preview lookup. The native client should disconnect immediately on sign-out and end its WorkOS session. A local authentication version bump invalidates pending grants and existing streams. For complete lockout, revoke the WorkOS session or remove the account from the rollout and restart the process.
- Missing or expired authentication returns HTTP 401. Ineligible accounts and machine refusals return 403. Provider and account lookup outages fail closed. Grant exhaustion returns 429. Never put tokens or grants in URLs or include raw error details in evidence.

## Lifecycle and recovery

| Result | Interpretation and next action |
| --- | --- |
| `ready` | The sandbox is started with the approved profile. A user may attempt a connection. Verify actual pixels and input separately. |
| `sleeping` | Stopped, archived or paused. Leave the sandbox untouched. Refresh after a separately authorized lifecycle action. |
| `starting` | Creating, starting, restoring or resuming. Wait for the owner’s operation to finish, then refresh. |
| `headless` | The started sandbox has a different snapshot. Ask the operator to verify the approved graphical assignment. Never reset or relabel an existing workspace to clear this state. |
| `unavailable` | Busy, missing metadata, lifecycle conflict, trust or binding mismatch, or provider lookup failure. Check the runner’s existing recovery procedure and wait for cleanup or operator resolution. |
| Upgrade HTTP 409 | The desktop service is inactive. Check the approved graphical services separately. Request a fresh grant after recovery. |
| HTTP 401 or 403 | Discard the grant and refresh the session and inventory. Resolve revoked access, subscription or ownership changes before reconnecting. |
| HTTP 429 or 503, lost stream or gateway restart | Back off and check readiness. After recovery, authenticate again as needed, refresh inventory, confirm machine selection and use a new grant. Never replay input or a previous grant. |

## Verify and roll back

Run `corepack pnpm exec tsx --conditions=react-server --test lib/desktop/*.test.ts lib/runner/daytona/snapshot-script.test.ts` for local checks. These use generated signing keys and loopback sockets. They do not certify live WorkOS, TLS, billing, Daytona or an installed Chat build.

For a separate two-identity HTTPS and WSS rehearsal, run `node --import tsx --conditions=react-server --test scripts/fixtures/cloud-qualification.test.ts` with Node 24 and OpenSSL installed. The disposable PKCE fixture exercises subscriber and guest accounts, interruption, reconnect, renewal and revocation over loopback. Its echo server cannot verify pixels. Record the matching Chat graphical test separately.

For an authorized staging rehearsal, record the exact gateway and Chat revisions. Use two isolated subscribers and an approved existing desktop. Confirm each account sees only its own machines, reject the other account's ID, reject a reused grant, verify real pixels and explicit input, observe renewal, then verify stream termination on WorkOS logout and subscription loss. Check that a sleeping sandbox remained stopped and a headless one was unavailable. Verify no raw credentials, previews or frames were captured. Record timings and sanitized outcomes only. End test sessions and remove temporary rollout access.

To roll back, close TLS ingress, stop the supervised process and disable restart. Verify both listeners disappear, open streams disconnect and old grants cannot be used. Remove rollout IDs and set `DESKTOP_ENABLED=0`. Revoke the deployment credentials through their owners if necessary. The gateway rollback leaves the web app and sandbox unchanged. Have the staging owner close graphical services, review isolated resources and confirm cleanup before restoring admissions. Never point an older gateway at the new deployment automatically. Recheck the exact revision, configuration, probe results and desktop isolation before restoring ingress.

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
