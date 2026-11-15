import {
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

export const SESSION_COOKIE = "zc_session";

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;
const LOGIN_WINDOW_MS = 1000 * 60 * 10;
const LOGIN_MAX_ATTEMPTS = 8;
const PASSWORD_KEY_LENGTH = 64;

/** A signed-in user, as returned to the client. */
export interface AuthUser {
  username: string;
}

interface StoredUser {
  username: string;
  salt: string;
  hash: string;
  createdAt: string;
}

interface UsersFile {
  version: number;
  users: StoredUser[];
}

interface SessionPayload {
  u: string;
  exp: number;
}

export interface AuthOptions {
  /** JSON file holding salted password hashes. */
  usersFile: string;
  /** HMAC key used to sign session cookies. */
  secret: string;
  /** Login written to `usersFile` the first time it is missing. */
  seedUsername?: string;
  seedPassword?: string;
  /** Add the Secure attribute to the session cookie (HTTPS deployments). */
  secureCookies?: boolean;
}

export interface Auth {
  init(): Promise<void>;
  /** Handles `/api/auth/*`; returns true when it answered the request. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** The signed-in user for a request, or null. */
  user(req: IncomingMessage): AuthUser | null;
  /** Passes the request through, or writes 401/302 and returns false. */
  allow(req: IncomingMessage, res: ServerResponse): boolean;
  /** WebSocket upgrade check; writes a raw 401 when it rejects. */
  allowUpgrade(
    req: IncomingMessage,
    socket: { write(s: string): unknown; destroy(): unknown },
  ): boolean;
}

export function hashPassword(
  password: string,
  salt = randomBytes(16).toString("hex"),
): { salt: string; hash: string } {
  const hash = scryptSync(
    password.normalize("NFKC"),
    salt,
    PASSWORD_KEY_LENGTH,
  ).toString("hex");
  return { salt, hash };
}

export function verifyPassword(
  password: string,
  salt: string,
  hash: string,
): boolean {
  const candidate = scryptSync(
    password.normalize("NFKC"),
    salt,
    PASSWORD_KEY_LENGTH,
  );
  const expected = Buffer.from(hash, "hex");
  return (
    candidate.length === expected.length && timingSafeEqual(candidate, expected)
  );
}

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) cookies[name] = decodeURIComponent(value);
  }
  return cookies;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
      // Login bodies are tiny; refuse to buffer a stream that is not.
      if (body.length > 16 * 1024) req.destroy();
    });
    req.on("end", () => resolve(body));
    req.on("error", () => resolve(""));
  });
}

function requestIp(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded) {
    return forwarded.split(",")[0]!.trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}

const PUBLIC_PATHS = new Set([
  "/login",
  "/favicon.svg",
  "/robots.txt",
  "/site.webmanifest",
]);

function isPublicAsset(pathname: string): boolean {
  return pathname.startsWith("/assets/") || PUBLIC_PATHS.has(pathname);
}

/**
 * Cookie-based authentication for the SPA, its REST API and both WebSockets.
 *
 * Users live in a small JSON file with scrypt hashes, so the password never
 * sits in the repository or in the process environment after the first boot.
 * Sessions are stateless: the cookie carries `username`, an expiry and an
 * HMAC over both, which keeps restarts from logging everybody out.
 */
export function createAuth(options: AuthOptions): Auth {
  const users = new Map<string, StoredUser>();
  const attempts = new Map<string, { count: number; first: number }>();
  let initialized = false;

  const secure = options.secureCookies === true;

  const sign = (payload: string): string =>
    createHmac("sha256", options.secret).update(payload).digest("base64url");

  const serializeCookie = (value: string, maxAgeSeconds: number): string => {
    const attributes = [
      `${SESSION_COOKIE}=${encodeURIComponent(value)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Lax",
      `Max-Age=${maxAgeSeconds}`,
    ];
    if (secure) attributes.push("Secure");
    return attributes.join("; ");
  };

  const issueSession = (username: string): string => {
    const payload: SessionPayload = {
      u: username,
      exp: Date.now() + SESSION_TTL_MS,
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${encoded}.${sign(encoded)}`;
  };

  const readSession = (req: IncomingMessage): AuthUser | null => {
    const raw = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!raw) return null;
    const dot = raw.lastIndexOf(".");
    if (dot <= 0) return null;
    const encoded = raw.slice(0, dot);
    const signature = raw.slice(dot + 1);
    const expected = sign(encoded);
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
    ) {
      return null;
    }
    try {
      const payload = JSON.parse(
        Buffer.from(encoded, "base64url").toString("utf8"),
      ) as SessionPayload;
      if (typeof payload.u !== "string" || typeof payload.exp !== "number") {
        return null;
      }
      if (payload.exp < Date.now()) return null;
      if (!users.has(payload.u)) return null;
      return { username: payload.u };
    } catch {
      return null;
    }
  };

  const sendJson = (
    res: ServerResponse,
    status: number,
    body: unknown,
    headers: Record<string, string | string[]> = {},
  ): void => {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...headers,
    });
    res.end(JSON.stringify(body));
  };

  const tooManyAttempts = (key: string): number | null => {
    const entry = attempts.get(key);
    if (!entry) return null;
    const elapsed = Date.now() - entry.first;
    if (elapsed > LOGIN_WINDOW_MS) {
      attempts.delete(key);
      return null;
    }
    if (entry.count < LOGIN_MAX_ATTEMPTS) return null;
    return Math.ceil((LOGIN_WINDOW_MS - elapsed) / 1000);
  };

  const recordFailure = (key: string): void => {
    const entry = attempts.get(key);
    if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) {
      attempts.set(key, { count: 1, first: Date.now() });
      return;
    }
    entry.count += 1;
  };

  return {
    async init() {
      if (initialized) return;
      initialized = true;

      let file: UsersFile | null = null;
      try {
        file = JSON.parse(
          await readFile(options.usersFile, "utf8"),
        ) as UsersFile;
      } catch {
        file = null;
      }

      if (!file || !Array.isArray(file.users) || file.users.length === 0) {
        if (!options.seedUsername || !options.seedPassword) {
          throw new Error(
            `No users in ${options.usersFile}. Set ZC_ADMIN_USER and ` +
              "ZC_ADMIN_PASSWORD for the first boot.",
          );
        }
        const { salt, hash } = hashPassword(options.seedPassword);
        file = {
          version: 1,
          users: [
            {
              username: options.seedUsername,
              salt,
              hash,
              createdAt: new Date().toISOString(),
            },
          ],
        };
        await mkdir(path.dirname(options.usersFile), { recursive: true });
        await writeFile(
          options.usersFile,
          `${JSON.stringify(file, null, 2)}\n`,
          { mode: 0o600 },
        );
      }

      for (const user of file.users) {
        if (typeof user.username === "string") users.set(user.username, user);
      }
    },

    async handle(req, res) {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      const method = (req.method ?? "GET").toUpperCase();
      if (!pathname.startsWith("/api/auth/")) return false;

      if (pathname === "/api/auth/me" && method === "GET") {
        const user = readSession(req);
        if (!user) {
          sendJson(res, 401, { error: "Unauthorized" });
          return true;
        }
        sendJson(res, 200, { user });
        return true;
      }

      if (pathname === "/api/auth/login" && method === "POST") {
        const key = `${requestIp(req)}:${pathname}`;
        const retryAfter = tooManyAttempts(key);
        if (retryAfter !== null) {
          sendJson(
            res,
            429,
            { error: `Too many attempts. Retry in ${retryAfter}s.` },
            { "Retry-After": String(retryAfter) },
          );
          return true;
        }

        let input: { username?: unknown; password?: unknown } = {};
        try {
          input = JSON.parse(await readBody(req)) as typeof input;
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return true;
        }

        const username =
          typeof input.username === "string" ? input.username.trim() : "";
        const password =
          typeof input.password === "string" ? input.password : "";
        const stored = users.get(username);
        const valid =
          stored !== undefined &&
          verifyPassword(password, stored.salt, stored.hash);

        if (!valid) {
          recordFailure(key);
          sendJson(res, 401, { error: "Invalid username or password" });
          return true;
        }

        attempts.delete(key);
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Set-Cookie": serializeCookie(
            issueSession(stored.username),
            Math.floor(SESSION_TTL_MS / 1000),
          ),
        });
        res.end(JSON.stringify({ user: { username: stored.username } }));
        return true;
      }

      if (pathname === "/api/auth/logout" && method === "POST") {
        res.writeHead(200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          "Set-Cookie": serializeCookie("", 0),
        });
        res.end(JSON.stringify({ ok: true }));
        return true;
      }

      sendJson(res, 404, { error: "Not found" });
      return true;
    },

    user(req) {
      return readSession(req);
    },

    allow(req, res) {
      if (readSession(req)) return true;

      const url = new URL(req.url ?? "/", "http://localhost");
      const pathname = url.pathname;
      const method = (req.method ?? "GET").toUpperCase();

      if (pathname.startsWith("/api/auth/")) return true;
      if (isPublicAsset(pathname)) return true;

      if (pathname.startsWith("/api/") || pathname.startsWith("/hooks/")) {
        sendJson(res, 401, { error: "Unauthorized" });
        return false;
      }

      // A browser navigation: send people to the login screen. Anything else
      // (HEAD, assets fetched without a session) falls through to static files.
      const acceptsHtml = String(req.headers.accept ?? "").includes(
        "text/html",
      );
      if ((method === "GET" || method === "HEAD") && acceptsHtml) {
        res.writeHead(302, {
          Location: `/login?next=${encodeURIComponent(pathname + url.search)}`,
          "Cache-Control": "no-store",
        });
        res.end();
        return false;
      }

      return true;
    },

    allowUpgrade(req, socket) {
      if (readSession(req)) return true;
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return false;
    },
  };
}

/** Load a stable signing key from the environment or a local file. */
export async function resolveAuthSecret(
  file: string,
  fromEnv: string | undefined,
): Promise<string> {
  const env = fromEnv?.trim();
  if (env) return env;
  try {
    const existing = (await readFile(file, "utf8")).trim();
    if (existing) return existing;
  } catch {
    // First boot: fall through and generate one.
  }
  const secret = randomBytes(32).toString("hex");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${secret}\n`, { mode: 0o600 });
  return secret;
}
