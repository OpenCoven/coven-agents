# Subscriber desktops for Chat

Chat can view and control an existing private Daytona desktop through one dedicated Node process. The gateway is off by default. It runs separately from the Next.js site, including when that site runs on Vercel. The browser console's `RUNNER_LIVE_VIEW` flag has no effect here. The gateway never provisions, starts, resets, relabels or deletes a sandbox. It does not launch the desktop. Existing compute and network usage can still cost money.

## Prepare the graphical sandbox separately

Use a dedicated staging tenant, runner deployment and provider project. This procedure describes an operator deployment after authorization. Snapshot creation, prewarming a sandbox, starting Computer Use and using a preview may incur charges. None belongs in health checks, client retries, automated tests or an unattended rollout.

1. Choose a fresh immutable `coven-agents-copilot-N` name with N at least 4. Generations 1 through 3 are headless. In an isolated build environment, set `DAYTONA_SNAPSHOT` and `DESKTOP_SNAPSHOT` to that same new name and supply only approved build credentials, target and runner resource settings. Use a clean checkout with no dotenv files. After separate build approval, run `corepack pnpm daytona:snapshot --desktop` exactly once. A bare snapshot command still builds the headless profile. The tool refuses to replace existing generations. Never change the production runner's snapshot for this rehearsal. A policy change there can trigger persistent workspace replacement.
2. Review [the image recipe](../../lib/runner/daytona/image.ts) and [Daytona's package requirements](https://www.daytona.io/docs/en/vnc-access/). The graphical build appends Xvfb, XFCE, x11vnc, noVNC, websockify, D-Bus, fonts and X11 libraries to the runner image with its pinned harnesses and workspace. It includes no local build context, credential environment, listener or custom entrypoint. The base tag and Debian package repositories can advance. Record the source revision and exact immutable provider snapshot for repeat use. An authorized `corepack pnpm daytona:snapshot --verify` checks active state and capacity only. A name or capacity match cannot establish graphical support.
3. Apply the reviewed migration chain through `0053_desktop_reservation` on the isolated staging database following the release procedure. Keep the gateway disabled. Use a verified staging subscriber with no harness secrets and a project with no production credentials. Use the ordinary agent creation flow to create a dedicated agent with no prior workspace. Wait for automatic prewarm to finish, with both sandbox and warm status `ready`. Prewarm probes installed harnesses without staging credentials. Do not submit a run or issue an owner credential.
4. Use the staging owner's private lifecycle record to identify the exact sandbox ID, first sandbox generation (1), tenant and approved graphical snapshot. Pin it using authenticated same-origin `POST /api/agents/<agentId>/sandbox/binding` with the observed `expectedSandboxId` and numeric `expectedGeneration`. This verifies the live provider binding using the subscriber session. Skip the bearer-only inspection endpoint. Issuing its owner credential disqualifies the agent. Never adopt an unrelated sandbox or edit a trust field, label or generation. Keep admissions closed to other staging traffic while preparing the reservation.
5. Complete the one-way reservation below before allowing interactive access. If a run or credential races the reservation, the database lock serializes the operations and the incompatible operation is refused. Confirm that no unapproved workspace, console session, credential or volume is present.
6. An authorized operator can use [Daytona Computer Use](https://www.daytona.io/docs/en/computer-use/) on that already-running sandbox to start the graphical services separately. Confirm private binary RFB over `/websockify` on the two distinct, private endpoints below. Validate this against the actual snapshot and proxy in staging. Do not publish raw VNC, noVNC or preview ports. Keep provider URLs out of Chat, logs and evidence. A viewing grant exposes the entire unredacted desktop. Interactive access also requires a separate grant and a dedicated controller endpoint.

### Qualify the two graphical services before opening ingress

Use the reviewed private snapshot and a supervisor outside the desktop user's authority. A stock Computer Use listener alone is insufficient. The gateway does not parse or rewrite RFB. It selects an exact signed preview port from a redeemed lease and verifies the sandbox, port, protocol and preview host. There is no fallback. The desktop service itself must enforce input permissions. Never route both ports to one input-capable listener.

| Permission | Private WebSocket endpoint | Required RFB service |
| --- | --- | --- |
| View | 6081 | Dedicated x11vnc with `-viewonly -safer -nosel -forever -shared` on the same locked-down display |
| Control | 6080 | Exclusive x11vnc with `-once -nevershared -dontdisconnect -safer -nosel` and supervised input cleanup between clients |

The [Chat rehearsal](https://github.com/OpenCoven/chat/pull/1143) contains an isolated example with no external networking. Keep raw RFB on loopback within the service boundary. Only the authenticated preview proxy may reach the WebSocket listeners. A user who can replace a listener, change the supervisor, connect directly to another service or run privileged commands invalidates this design. Prove those isolation properties separately on the designated image. If the managed service does not support them, keep ingress closed. Do not launch a second listener over an existing service. The underlying provider status only establishes Computer Use availability.

1. With synthetic content and approved resources, verify two separate viewers and a client configured to transmit pointer and keyboard events over a viewing grant. Confirm that the visible clock advances and neither input marker changes. A locally suppressed click is insufficient.
2. Request control using the same selection. Confirm a new connection, both markers changing and a second control connection refused. Interrupt while holding a key and a pointer button. Require the supervisor to release both and verify the X state before another controller can enter. Repeat under active revocation.
3. Relinquish control and verify a new viewing grant. Repeat on account switch, restart, stale generation, guest and revoked accounts. Stop on any residual access. Require zero streams after logout and termination within 20 seconds of each authority loss.

### Reserve a dedicated desktop

Use a separate operator process in a clean checkout. Only the operator needs permission to update the `desktopState` column on `RunnerAgent`. Give that login read access to the agent fields used by [the reservation query](../../lib/db/queries.ts) and to `agentId` on `RunnerRun` and `RunnerOwnerCredential`. Use a verified TLS `POSTGRES_URL` as described below. Leave `DESKTOP_ENABLED` unset and do not supply WorkOS, billing, harness or provider secrets. Supply `DESKTOP_ASSIGNMENT` privately as one JSON object with exactly `accountId` (local account UUID), `agentId` (agent UUID), `expectedSandboxId` (pinned provider ID) and `expectedGeneration` (the number 1). Never put these values on the command line. Run the read-only database check first.

```sh
node --import tsx --conditions=react-server scripts/desktop-reservation.ts --check
```

Review the exact tuple against the verified pin and the intended subscriber. Only after authorization, run the following command once in that same isolated environment. It permanently dedicates this agent to interactive use. It cannot grant a subscription or start a sandbox.

```sh
node --import tsx --conditions=react-server scripts/desktop-reservation.ts --reserve
```

The reservation requires a newly created, clean, idle, prewarmed and pinned agent with no prior runs or owner credentials. Legacy agents are ineligible because retention can remove prior records. The first run permanently disqualifies a fresh agent even after cancellation or pruning. A completed unrestricted run may leave a mandatory cleanup obligation. Never clear it for desktop access. Reservation sets the trust classification to unrestricted because the desktop accepts arbitrary input. It also locks the binding and blocks every future run and owner credential until decommission, including while the gateway is offline. Ordinary clean, restricted and unrestricted machines cannot qualify by trust alone. Remove the operator login and assignment from the deployment environment after use.

On every authorization and renewal the gateway requires the exact reserved binding and refuses busy agents, nonterminal dispatch or outstanding attempt, command or session references. It compares observed resources, idle policy, network restrictions, volume and pool settings against the runner policy in addition to requiring a current configuration stamp. The returned signed preview must name the verified sandbox and numeric port 6081 for viewing or 6080 for control. Shared desktops and untrusted users on the gateway host are outside this deployment model.

## Preflight without activating services

Run `corepack pnpm desktop:gateway --preflight` from the service checkout with the gateway settings below and the four public build settings for the intended Chat candidate. Copy only public settings into the candidate. The preflight compares `OPENCOVEN_SCREEN_WORKOS_CLIENT_ID` and `OPENCOVEN_SCREEN_WORKOS_ISSUER_MODE` (default `client`) with their gateway counterparts. Set `OPENCOVEN_SCREEN_GATEWAY` and `OPENCOVEN_SCREEN_ACCOUNT_ORIGIN` to separate approved HTTPS origins with no trailing slash. The offline command emits field names and booleans only, opens no listener and makes no network requests. Missing or invalid configuration exits nonzero. A valid configuration cannot establish identity or provider access.

Only on the authorized host, append `--probes` to check the existing private health and readiness endpoints. `processHealthy` reports the private health response. Only successful readiness establishes `dependencyReachable` and `databaseAuthorizationVerified`, both limited to the running process's restricted database reader. A failed readiness check can also mean that the process is draining, so dependency status stays unknown in that case. Confirm the revision and environment separately. On failure, inspect service state, migrations, TLS trust and reader privileges before retrying. Null means untested. Identity, subscription, ownership, graphics and acceptance require the separate authenticated rehearsal. Never send a token to preflight or treat a successful exit as acceptance.

Set `DESKTOP_CONTROL_ACCOUNT_IDS` to an explicit subset of `DESKTOP_ACCOUNT_IDS` for eligible controllers only. Omit it to disable control. Run one gateway replica. Each grant is bound to a single operation and only one controller can connect per sandbox. Editing environment files does not revoke running access. Remove ingress and stop the process before rotating credentials or changing allowlists. Revoke old credentials, restart with replacement values, verify fresh readiness, confirm old grants fail and repeat the isolated acceptance checks before restoring ingress. Never roll back to a gateway that issues unscoped grants while the pilot is reachable.

## Prepare an isolated deployment

1. Choose an approved dedicated HTTPS origin for the gateway. Configure Chat to use that origin and the same WorkOS application as the service. Register the exact native PKCE redirect URI and sign-out destination with WorkOS. Never distribute the WorkOS API key to Chat. Sign in to the web app first so the subscriber has a verified local account. Billing stays at the web app's `/account` page.
2. On a trusted host, install Node 24 and the locked workspace with `corepack pnpm install --frozen-lockfile`, including the TypeScript launcher. Use a fresh checkout at the reviewed revision. Keep the directory read-only to the service account and free of dotenv files, debugging, telemetry and shell tracing. Supply secrets via the supervisor. Never copy the web app's complete environment. Exclude billing, operator, harness and credential-decryption keys.
3. Give a dedicated login read-only PostgreSQL access to the columns below. Set `POSTGRES_URL` to a direct PostgreSQL URI including username, hostname, database and `sslmode=verify-full`. Set a three-second server statement timeout and disable database statement and parameter logging. The desktop client uses five-second connect, queue and query timeouts. Set the login's default transaction mode to read only. Use a dedicated login without role memberships, administrative flags, database or public schema creation rights, write privileges or extra reads on public tables. Check other schemas, functions, default grants and the search path separately. The gateway verifies that all three relations resolve to the public schema. It checks effective public relation privileges during startup, readiness and every account lookup, including live rechecks. Required column access is exercised at startup and readiness. Missing permissions fail the affected queries closed.
4. Supply `WORKOS_AUTH_ENABLED=1`, `WORKOS_CLIENT_ID` and `WORKOS_API_KEY`. Verify the [WorkOS session token issuer](https://workos.com/docs/reference/authkit/session-tokens). The default `DESKTOP_WORKOS_ISSUER_MODE=client` accepts exactly `https://api.workos.com/user_management/<clientId>` for the configured application. Set `DESKTOP_WORKOS_ISSUER_MODE=legacy` only for a confirmed legacy environment using `https://api.workos.com` with or without a trailing slash. Both modes require the matching signed client ID. Alternate issuers are unsupported.
5. Set `DESKTOP_ENABLED=1` and `DESKTOP_ACCOUNT_IDS` to a comma-separated list of permitted local account UUIDs. Empty or malformed lists prevent startup. Supply a least-privilege `DAYTONA_API_KEY` for the isolated project, `DAYTONA_API_URL=https://app.daytona.io/api`, `DAYTONA_TARGET`, `DAYTONA_SNAPSHOT`, `DESKTOP_SNAPSHOT` and `DAYTONA_DOMAIN_ALLOW_LIST`. Match the runner's policy inputs including the resource profile and, when applicable, `GITHUB_TEAMS_ENABLED` and `APP_ORIGIN`. Use the exact approved signed preview DNS suffix for `DESKTOP_PREVIEW_DOMAIN` (default `proxy.daytona.work`). A preview must use HTTPS and one port-prefixed label directly under that domain. Redirects are refused. The gateway uses [Daytona signed previews](https://www.daytona.io/docs/en/preview/) and requests [no activity extension](https://www.daytona.io/docs/en/custom-preview-proxy/) on the upstream WebSocket.
6. Run `corepack pnpm desktop:gateway --check` in the service environment. This validates local configuration without opening a listener or contacting dependencies. Start one instance with `corepack pnpm desktop:gateway` or the supervisor equivalent below. Keep all three application routes on this instance. A restart terminates all connections and discards outstanding in-memory grants.

| Read-only relation | Required columns |
| --- | --- |
| User | id, email, emailVerified, authVersion, subscribedUntil |
| RunnerAgent | id, tenant, name, status, desktopState, warmStatus, daytonaSandboxId, sandboxGeneration, sandboxLifecycle, sandboxTrust, pinnedSandboxId, pinnedSandboxGeneration |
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
TimeoutStopSec=10
LimitNOFILE=1024
MemoryMax=768M
LimitCORE=0
UMask=0077
```

The application binds to `127.0.0.1:3047`. The separate probe listener binds to `127.0.0.1:3048`. Never proxy it or use browser credentials. Send plain GETs directly from the host.

```sh
curl --noproxy '*' --max-time 3 --fail --silent --show-error http://127.0.0.1:3048/healthz
curl --noproxy '*' --max-time 3 --fail --silent --show-error http://127.0.0.1:3048/readyz
curl --noproxy '*' --max-time 3 --fail --silent --show-error http://127.0.0.1:3048/metrics
```

Health checks the process. Readiness verifies access to the exact database projections with zero-row queries and a two-second response deadline. Concurrent probes share one in-flight check. Success returns HTTP 200 and `{"ok":true}`. Timeout or database failure returns HTTP 503 and `{"ok":false}`. Keep ingress closed on failure. Check connectivity, schema and role grants, then repeat readiness. Avoid restart loops during a database outage. Neither endpoint validates live WorkOS, Daytona, subscriptions, TLS termination or graphical service availability.

The supervisor must remove ingress on failed readiness. Invalid or excessive access at initial boot exits before the application listener opens. During a database outage health stays up, readiness fails and the next authorization check terminates existing leases. The private metrics endpoint exposes numeric HTTP requests and refusals, pending upgrades, active and cumulative accepted streams, upstream sockets including those connecting or closing, controller reservations and the draining flag. The gateway holds each accepted controller reservation until both WebSockets close. Zero counts cannot establish remote input release. The graphical supervisor must confirm clean input state before admitting another controller. It contains no per-user, host, URL or session labels. Counters reset at restart. At most 128 application connections, 64 combined pending upgrades and relay pairs including pairs still closing and eight probe connections are admitted. Limit upstream connection rates separately.

For a routine restart remove ingress, send SIGTERM to Node and allow five seconds. New admissions stop immediately, readiness fails and the service continues to enforce access while existing viewers drain. At the deadline it terminates both pending upgrades and active streams. For emergency termination remove ingress, disable supervisor restart and send SIGINT directly to Node. A second stop signal also exits immediately. Confirm that both listeners and all upstream streams have closed. Restore the previously reviewed revision and environment and validate private readiness before reopening ingress. Viewers must request new grants.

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
- A successful response contains `accountId`, `email`, `subscribed` and `machines`. Each machine has a local agent `id`, display `name`, current sandbox `generation`, advisory `canControl` flag and `status` as described below. The gateway avoids Toolbox probes during inventory and revalidation because they can reset inactivity. Each explicit new stream connection asks the [Daytona VNC service](https://www.daytona.io/docs/en/vnc-access/) for its status. That explicit status check can affect inactivity. The gateway checks private status, exact provider ID, deterministic name, tenant and agent labels, credential boundary, sandbox generation, target, snapshot and current runner configuration identity before it contacts computer use.
- `POST /api/desktop/grant` takes the same Bearer authentication and a JSON body with exactly `accountId`, `id`, the listed positive integer `generation` and `permission` (either `view` or `control`). The server independently resolves eligibility and rejects stale selections. A successful reply contains the effective `permission`, a random `grant` and an ISO `expiresAt` for redemption within 30 seconds. Only 512 outstanding grants can be held at once.
- `WSS /api/desktop/stream` consumes the grant once in the Bearer header. Client and server exchange binary RFB messages. The only client text message allowed is JSON with exactly one `grant` property, obtained via another authenticated POST. Renew before 180 seconds or 60 seconds before token expiry, whichever comes first. Refresh the WorkOS token before renewing if needed. Renewal requires the same WorkOS user and session, local account, verified email, authentication version, agent, sandbox, generation and permission. The stream never receives a provider preview address.
- The gateway sends independent WebSocket pings every five seconds. A missing pong at the next check closes both sockets. Verify that the native relay, private bridges and ingress preserve ping and pong traffic. Closing the gateway connections alone cannot prove that the display has released input. The trusted supervisor must confirm clean input before accepting another controller.
- A lease lasts at most five minutes and ends earlier at access token, session or subscription expiry. The gateway rechecks authority and desktop ownership every ten seconds. Any failure closes both sockets. A stalled check cannot extend authorization beyond twenty seconds from the start of the last check. This includes the initial authorization and preview lookup. The native client should disconnect immediately on sign-out and end its WorkOS session. A local authentication version bump invalidates pending grants and existing streams. For complete lockout, revoke the WorkOS session or remove the account from the rollout and restart the process.
- Missing or expired authentication returns HTTP 401. Ineligible accounts and machine refusals return 403. Provider and account lookup outages fail closed. Grant exhaustion returns 429. Never put tokens or grants in URLs or include raw error details in evidence.

## Lifecycle and recovery

| Result | Interpretation and next action |
| --- | --- |
| `ready` | The sandbox is started with the approved profile. A user may attempt a connection. Verify actual pixels and input separately. |
| `sleeping` | Stopped, archived or paused. Leave the sandbox untouched. Refresh after a separately authorized lifecycle action. |
| `starting` | Creating, starting, restoring or resuming. Wait for the owner’s operation to finish, then refresh. |
| `headless` | The started sandbox has a different snapshot. Ask the operator to verify the approved graphical assignment. Never reset or relabel an existing workspace to clear this state. |
| `unavailable` | Missing reservation, busy agent, missing metadata, lifecycle conflict, trust or binding mismatch, or provider lookup failure. Check the runner’s existing recovery procedure and wait for cleanup or operator resolution. |
| Upgrade HTTP 409 | The desktop service is inactive or another controller is connected. Check the approved graphical services separately. Request a fresh grant after recovery. |
| HTTP 401 or 403 | Discard the grant and refresh the session and inventory. Resolve revoked access, subscription or ownership changes before reconnecting. |
| HTTP 429 or 503, lost stream or gateway restart | Back off and check readiness. After recovery, authenticate again as needed, refresh inventory, confirm machine selection and use a new grant. Never replay input or a previous grant. |

## Verify and roll back

Run `corepack pnpm exec tsx --conditions=react-server --test lib/desktop/*.test.ts lib/runner/daytona/snapshot-script.test.ts` for local checks. These use generated signing keys and loopback sockets. They do not certify live WorkOS, TLS, billing, Daytona or an installed Chat build.

Run `corepack pnpm db:verify` with a disposable local PostgreSQL instance to exercise agent creation, prewarm with a simulated provider, verified pinning, reservation, admission refusal and deletion. Never target a personal or hosted database.

### Disposable database and service checks

From an isolated checkout, use Node 24, OpenSSL 3, an idle local Docker context with the `postgres:17-bookworm` image already present and free loopback ports 3047 and 3048. Leave `DOCKER_HOST` and `POSTGRES_URL` unset. Run the following tests with no production environment loaded.

```sh
NODE_ENV=test COVEN_DESKTOP_TEST_DB=1 node --import tsx --conditions=react-server --test scripts/cloud-qualification.test.ts lib/desktop/service.test.ts
```

Each test owns a new TLS database and applies the full migration chain. An isolated child seeds four verified identities with production subscription overrides, binding and reservation operations. It returns only synthetic associations, migration count and the restricted login over IPC. Tests cover different subscriber streams, unaffiliated and revoked accounts, lost access, excess permissions, denial of stale grants, startup, restart, private probes and signal handling. Disposable identity and provider adapters never ship with the gateway. The production process test binds only local ports with synthetic keys and makes no authenticated provider calls. Run the graphical qualification documented in [Chat](https://github.com/OpenCoven/chat/blob/main/docs/remote-screens.md) to exercise the real native renderer and disconnected-viewer checks.

For a separate two-identity HTTPS and WSS rehearsal, run `node --import tsx --conditions=react-server --test scripts/cloud-qualification.test.ts` with Node 24 and OpenSSL installed. The disposable PKCE fixture exercises subscriber and guest accounts, interruption, reconnect, renewal and revocation over loopback. Its echo server cannot verify pixels. Record the matching Chat graphical test separately.

For an authorized staging rehearsal, record the exact gateway and Chat revisions. Use two isolated subscribers and an approved existing desktop. Confirm each account sees only its own machines, reject the other account's ID, reject a reused grant, verify real pixels and explicit input, observe renewal, then verify stream termination on WorkOS logout and subscription loss. Check that a sleeping sandbox remained stopped and a headless one was unavailable. Verify no raw credentials, previews or frames were captured. Record timings and sanitized outcomes only. End test sessions and remove temporary rollout access.

To roll back, close TLS ingress, stop the supervised process and disable restart. Verify both listeners disappear, open streams disconnect and old grants cannot be used. Remove rollout IDs and set `DESKTOP_ENABLED=0`. Revoke the deployment credentials through their owners if necessary. The gateway rollback leaves the web app and sandbox unchanged. Leave the database guards in place. Have the staging owner close graphical services and use the normal authorized agent deletion flow to decommission the reserved sandbox. Confirm provider deletion and database cleanup. Retain the reservation through any decommission failure and retry through the existing recovery process. Never clear the reservation, reverse the migration, reuse the interactive workspace for a run or downgrade to a gateway that ignores reservations. Never point an older gateway at the new deployment automatically. Recheck the exact revision, configuration, probe results and desktop isolation before restoring ingress.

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
