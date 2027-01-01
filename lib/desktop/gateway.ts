import "server-only";

import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
  STATUS_CODES,
} from "node:http";
import type { Duplex } from "node:stream";
import WebSocket, { type RawData, WebSocketServer } from "ws";
import {
  type DesktopAccess,
  type DesktopLease,
  preview,
  Refusal,
} from "./access";
import {
  DESKTOP_ERROR_CODES,
  DESKTOP_GRANT_REQUEST_SCHEMA,
  DESKTOP_RENEWAL_SCHEMA,
} from "./permissions";

const MAX_MESSAGE = 4 * 1024 * 1024;
const MAX_CONTROL = 512;

async function body(request: IncomingMessage) {
  if (
    request.headers["content-type"]?.split(";")[0]?.trim() !==
    "application/json"
  ) {
    throw new Refusal(415);
  }
  let input = "";
  for await (const chunk of request) {
    input += chunk.toString("utf8");
    if (input.length > MAX_CONTROL) {
      throw new Refusal(413);
    }
  }
  try {
    return DESKTOP_GRANT_REQUEST_SCHEMA.parse(JSON.parse(input));
  } catch {
    // biome-ignore lint/style/useErrorCause: Request content must not survive validation.
    throw new Refusal(400);
  }
}

async function handle(request: IncomingMessage, access: DesktopAccess) {
  const list =
    request.method === "GET" && request.url === "/api/desktop/machines";
  const grant =
    request.method === "POST" && request.url === "/api/desktop/grant";
  if (!(list || grant) || request.headers.origin) {
    throw new Refusal(404);
  }
  const input = grant ? await body(request) : null;
  const owner = await access.authenticate(
    new Request("https://gateway.invalid/", {
      headers: { authorization: request.headers.authorization ?? "" },
    })
  );
  return input ? access.issue(owner, input) : access.list(owner);
}

function reply(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(data));
}

function send(to: WebSocket, data: RawData, stop: () => void) {
  if (to.readyState !== WebSocket.OPEN || to.bufferedAmount > MAX_MESSAGE * 2) {
    stop();
    return;
  }
  to.send(data, { binary: true }, (error) => {
    if (error) {
      stop();
    }
  });
}

// No preview URL, upstream header, close reason or provider error crosses
// the gateway. Text on the client socket is reserved for single-use renewal.
function relay(
  client: WebSocket,
  upstream: WebSocket,
  access: DesktopAccess,
  initial: DesktopLease,
  checkMs: number,
  authorizedAt: number
) {
  let lease = initial;
  let checking = false;
  let renewing = false;
  let closed = false;
  let lastCheck = authorizedAt;
  let deadline: NodeJS.Timeout;
  const expired = () =>
    Date.now() >= Math.min(lease.deadline, lastCheck + checkMs * 2);
  const stop = () => {
    if (closed) {
      return;
    }
    closed = true;
    clearInterval(interval);
    clearInterval(heartbeat);
    clearTimeout(deadline);
    client.terminate();
    upstream.terminate();
  };
  // Reauthorization alone cannot detect a peer that stopped receiving
  // packets. Require independent WebSocket replies from both transports.
  const awaiting = new Set<WebSocket>();
  const heartbeat = setInterval(
    () => {
      if (awaiting.size || expired()) {
        stop();
        return;
      }
      for (const peer of [client, upstream]) {
        if (peer.readyState === WebSocket.OPEN) {
          awaiting.add(peer);
          peer.ping();
        }
      }
    },
    Math.min(5000, checkMs)
  );
  const arm = () => {
    clearTimeout(deadline);
    deadline = setTimeout(
      stop,
      Math.max(
        0,
        Math.min(lease.deadline, lastCheck + checkMs * 2) - Date.now()
      )
    );
  };
  const interval = setInterval(() => {
    if (expired()) {
      stop();
      return;
    }
    if (checking) {
      return;
    }
    checking = true;
    const snapshot = lease;
    const started = Date.now();
    access
      .recheck(snapshot)
      .then((result) => {
        checking = false;
        if (closed || snapshot !== lease) {
          return;
        }
        if (expired()) {
          stop();
          return;
        }
        lease.deadline = result.deadline;
        lastCheck = started;
        arm();
      })
      .catch(stop);
  }, checkMs);
  arm();
  for (const socket of [client, upstream]) {
    socket.on("pong", () => awaiting.delete(socket));
    socket.on("error", stop);
    socket.on("close", stop);
  }
  client.pause();
  upstream.on("open", () => client.resume());
  upstream.on("message", (data, binary) => {
    if (!binary || expired()) {
      return stop();
    }
    send(client, data, stop);
  });
  client.on("message", (data, binary) => {
    if (expired()) {
      return stop();
    }
    if (binary) {
      return send(upstream, data, stop);
    }
    if (renewing || !Buffer.isBuffer(data) || data.length > MAX_CONTROL) {
      return stop();
    }
    try {
      const { grant } = DESKTOP_RENEWAL_SCHEMA.parse(
        JSON.parse(data.toString())
      );
      renewing = true;
      const started = Date.now();
      access
        .redeem(grant, lease)
        .then((result) => {
          if (closed || expired()) {
            return stop();
          }
          renewing = false;
          ({ lease } = result);
          lastCheck = started;
          arm();
        })
        .catch(stop);
    } catch {
      stop();
    }
  });
}

function connectPreview(url: URL) {
  return new WebSocket(url, {
    followRedirects: false,
    handshakeTimeout: 8000,
    headers: { "X-Daytona-Skip-Last-Activity-Update": "true" },
    maxPayload: MAX_MESSAGE,
    perMessageDeflate: false,
  });
}

export function desktopGateway(
  access: DesktopAccess,
  domain: string,
  connect = connectPreview,
  checkMs = 10_000
) {
  let draining = false;
  let requests = 0;
  let refusals = 0;
  let opened = 0;
  const pending = new Set<Duplex>();
  const pairs = new Set<Promise<void>>();
  const upstreams = new Set<WebSocket>();
  const controllers = new Set<string>();
  const streams = new WebSocketServer({
    maxPayload: MAX_MESSAGE,
    noServer: true,
    perMessageDeflate: false,
  });
  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 10_000 },
    (request, response) => {
      requests += 1;
      response.on("finish", () => {
        if (response.statusCode >= 400) {
          refusals += 1;
        }
      });
      if (draining) {
        reply(response, 503, { error: DESKTOP_ERROR_CODES.unavailable });
        return;
      }
      handle(request, access)
        .then((data) =>
          draining
            ? reply(response, 503, { error: DESKTOP_ERROR_CODES.unavailable })
            : reply(response, 200, data)
        )
        .catch((error) =>
          reply(response, error instanceof Refusal ? error.status : 503, {
            error: DESKTOP_ERROR_CODES.unavailable,
          })
        );
    }
  );
  server.maxConnections = 128;
  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => socket.destroy());
    if (draining || pending.size + pairs.size >= 64) {
      socket.end(
        "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n"
      );
      return;
    }
    const grant = /^Bearer ([\w-]{43})$/u.exec(
      request.headers.authorization ?? ""
    )?.[1];
    if (
      !grant ||
      request.method !== "GET" ||
      request.url !== "/api/desktop/stream" ||
      request.headers.origin ||
      request.headers.upgrade?.toLowerCase() !== "websocket"
    ) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    // Start the revocation budget before any I/O. Provider latency and
    // queued event-loop callbacks must not buy extra time on this lease.
    const authorizedAt = Date.now();
    const staleAt = authorizedAt + checkMs * 2;
    const reject = (status = 503) => {
      if (!socket.destroyed && !socket.writableEnded) {
        socket.end(
          `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n`
        );
      }
    };
    pending.add(socket);
    const timeout = setTimeout(() => {
      release();
      reject();
    }, checkMs * 2);
    function release() {
      clearTimeout(timeout);
      pending.delete(socket);
      socket.off("close", release);
    }
    socket.once("close", release);
    const stale = (lease: DesktopLease) =>
      draining ||
      !pending.has(socket) ||
      socket.destroyed ||
      socket.writableEnded ||
      Date.now() >= Math.min(staleAt, lease.deadline);
    access
      .redeem(grant)
      .then(async ({ lease, sandbox }) => {
        if (stale(lease)) {
          return reject();
        }
        const url = await preview(sandbox, domain, lease.permission);
        if (stale(lease)) {
          return reject();
        }
        const key = lease.permission === "control" ? lease.sandboxId : null;
        if (key && controllers.has(key)) {
          return reject(409);
        }
        // Reserve before upgrade. Failed upgrades have only a raw socket.
        // Accepted ones retain their slot until both WebSockets have closed.
        if (key) {
          controllers.add(key);
        }
        const releaseController = () => {
          if (key) {
            controllers.delete(key);
          }
        };
        socket.once("close", releaseController);
        streams.handleUpgrade(request, socket, head, (client) => {
          socket.off("close", releaseController);
          const closed = Promise.withResolvers<void>();
          pairs.add(closed.promise);
          let remaining = 1;
          const peerClosed = () => {
            remaining -= 1;
            if (remaining === 0) {
              releaseController();
              pairs.delete(closed.promise);
              closed.resolve();
            }
          };
          client.once("close", peerClosed);
          let upstream: WebSocket | undefined;
          try {
            opened += 1;
            const peer = connect(url);
            upstream = peer;
            remaining += 1;
            upstreams.add(peer);
            peer.once("close", () => {
              upstreams.delete(peer);
              peerClosed();
            });
            relay(client, peer, access, lease, checkMs, authorizedAt);
          } catch {
            client.terminate();
            upstream?.terminate();
          }
        });
      })
      .catch((error) => reject(error instanceof Refusal ? error.status : 503))
      .finally(release);
  });
  function metrics() {
    return {
      active: streams.clients.size,
      controllers: controllers.size,
      draining,
      opened,
      pending: pending.size,
      refusals,
      requests,
      upstreams: upstreams.size,
    };
  }
  // closeAllConnections excludes upgraded sockets. Keep rechecking their
  // leases while the supervisor allows existing viewers to disconnect.
  function drain(graceMs = 5000) {
    draining = true;
    const closed = Promise.withResolvers<void>();
    const timer = setTimeout(() => {
      for (const socket of pending) {
        socket.destroy();
      }
      pending.clear();
      for (const client of streams.clients) {
        client.terminate();
      }
      for (const peer of upstreams) {
        peer.terminate();
      }
      server.closeAllConnections();
      closed.resolve();
    }, graceMs);
    server.close(() => closed.resolve());
    // No new pairs can start after draining is set, even if a preview
    // request is still in flight when this snapshot is taken.
    return Promise.all([closed.promise, ...pairs]).then(() => {
      clearTimeout(timer);
    });
  }
  return Object.assign(server, { drain, metrics });
}
