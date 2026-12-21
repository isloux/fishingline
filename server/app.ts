import "./nodeVersion";
import Fastify, { FastifyInstance, FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import { resolve } from "path";
import { Hex32, Ledger, LedgerError } from "../ledger/types";
import { Auth, SESSION_DAYS, checkPassword, hashPassword } from "./auth";
import type { Db } from "./db";
import { SqliteLedger } from "./sqliteLedger";

export interface AppOptions {
  db: Db;
  /** The site's own address, e.g. https://poker.example. Writes from elsewhere are refused. */
  origin: string;
  /** Folder of a built frontend to serve from the same address. */
  staticDir?: string;
  /** Set when behind a reverse proxy, so that limits see the real client address. */
  trustProxy?: boolean;
  logger?: boolean;
  /** Requests per minute from one address. A whole club may share one at a live event. */
  limits?: { requests?: number; logins?: number; signUps?: number };
}

type Method = Exclude<keyof Ledger, "kind" | "maxBatch">;

/** What /api/ledger/<method> exposes, with the number of arguments each takes. */
const READS: Partial<Record<Method, number>> = {
  me: 0,
  playerOf: 1,
  seasonCount: 0,
  season: 1,
  tournamentCount: 0,
  tournament: 1,
  allEntries: 1,
  activeEntryOf: 2,
  placeOf: 2,
  computeResultsHash: 1,
  events: 1,
};
const WRITES: Partial<Record<Method, number>> = {
  register: 1,
  withdraw: 1,
  startTournament: 1,
  closeLateReg: 1,
  markNoShow: 2,
  eliminate: 2,
  undoElimination: 1,
  finish: 2,
  cancelTournament: 2,
  createSeason: 2,
  closeSeason: 1,
  createTournament: 2,
  setDirector: 2,
  lockResults: 1,
  setActive: 2,
};

const STATUS: Record<string, number> = {
  InvalidArgument: 400,
  InvalidUsername: 400,
  InvalidPassword: 400,
  BatchTooLarge: 400,
  NotAuthenticated: 401,
  InvalidCredentials: 401,
  NotDirector: 403,
  OwnableUnauthorizedAccount: 403,
  ForeignOrigin: 403,
  NotFound: 404,
  UnknownTournament: 404,
  UnknownSeason: 404,
  UnknownPlayer: 404,
  RateLimited: 429,
};

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: opts.trustProxy ?? false,
    bodyLimit: 128 * 1024,
  });
  const origin = new URL(opts.origin).origin;
  const secure = origin.startsWith("https:");
  // The __Host- prefix makes browsers insist on Secure and on this exact host.
  const cookieName = secure ? "__Host-ledger" : "ledger";
  const cookieOptions = { path: "/", httpOnly: true, sameSite: "lax" as const, secure };

  const ledger = new SqliteLedger(opts.db);
  const auth = new Auth(opts.db, ledger);

  await app.register(cookie);
  await app.register(rateLimit, {
    max: opts.limits?.requests ?? 600,
    timeWindow: "1 minute",
    // The app's own files don't count: a whole club may open it at once behind one address.
    allowList: (req) => req.url.startsWith("/_app/"),
    errorResponseBuilder: () => new LedgerError("RateLimited", "too many requests; try again shortly"),
  });

  app.setErrorHandler((e: any, req, reply) => {
    if (e instanceof LedgerError) {
      return reply.code(STATUS[e.code] ?? 409).send({ error: { code: e.code, message: e.message } });
    }
    // Fastify's own refusals: malformed JSON, oversized body...
    if (e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send({ error: { code: "InvalidArgument", message: e.message } });
    }
    req.log.error(e);
    return reply.code(500).send({ error: { code: "BackendError", message: "internal error" } });
  });

  const token = (req: FastifyRequest) => req.cookies[cookieName];
  const signedIn = (req: FastifyRequest): Hex32 => {
    const user = auth.userOf(token(req));
    if (!user) throw new LedgerError("NotAuthenticated", "sign in first");
    return user;
  };
  /** Browsers always send Origin on a POST, so this stops other sites acting for a user. */
  const sameOrigin = async (req: FastifyRequest) => {
    if (req.headers.origin !== origin) throw new LedgerError("ForeignOrigin", "request from another site");
  };
  const body = (req: FastifyRequest) => (req.body ?? {}) as Record<string, unknown>;

  await app.register(
    async (api) => {
      api.addHook("onSend", async (_req, reply) => {
        reply.header("cache-control", "no-store");
      });

      // ---------------------------------------------------------- accounts

      const perMinute = (max: number) => ({ rateLimit: { max, timeWindow: "1 minute" } });
      const setCookie = { ...cookieOptions, maxAge: SESSION_DAYS * 86_400 };

      api.post(
        "/auth/signup",
        { preHandler: sameOrigin, config: perMinute(opts.limits?.signUps ?? 30) },
        async (req, reply) => {
          const s = await auth.signUp(body(req).username, body(req).password);
          reply.setCookie(cookieName, s.token, setCookie);
          return { result: s.userId };
        }
      );
      api.post(
        "/auth/login",
        { preHandler: sameOrigin, config: perMinute(opts.limits?.logins ?? 60) },
        async (req, reply) => {
          const s = await auth.signIn(body(req).username, body(req).password, req.ip);
          reply.setCookie(cookieName, s.token, setCookie);
          return { result: s.userId };
        }
      );
      api.post("/auth/logout", { preHandler: sameOrigin }, async (req, reply) => {
        auth.signOut(token(req));
        reply.clearCookie(cookieName, cookieOptions);
        return { result: null };
      });
      api.post(
        "/auth/password",
        { preHandler: sameOrigin, config: perMinute(10) },
        async (req, reply) => {
          const fresh = await auth.changePassword(signedIn(req), body(req).current, body(req).next);
          reply.setCookie(cookieName, fresh, setCookie);
          return { result: null };
        }
      );
      api.post(
        "/auth/recover",
        { preHandler: sameOrigin, config: perMinute(10) },
        async (req) => {
          const caller = signedIn(req);
          // Refuse before the slow hash; recoverPlayer checks again as it writes.
          if (!(await ledger.as(caller).me())?.isSuperuser) throw new LedgerError("OwnableUnauthorizedAccount");
          const { userId, newPassword, reason } = body(req) as any;
          const hash = await hashPassword(checkPassword(newPassword));
          ledger.as(caller).recoverPlayer(userId, hash, reason);
          return { result: null };
        }
      );

      // ------------------------------------------------------------ ledger

      for (const [methods, isWrite] of [
        [READS, false],
        [WRITES, true],
      ] as const) {
        for (const [method, arity] of Object.entries(methods)) {
          api.post(`/ledger/${method}`, isWrite ? { preHandler: sameOrigin } : {}, async (req) => {
            const args = body(req).args;
            if (!Array.isArray(args) || args.length > arity) {
              throw new LedgerError("InvalidArgument", `expected { "args": [...] } with ${arity} item(s)`);
            }
            // Reads are open to anyone, as they are on chain.
            const caller = isWrite ? signedIn(req) : auth.userOf(token(req));
            const result = await (ledger.as(caller) as any)[method](...args);
            return { result: result ?? null };
          });
        }
      }

      api.all("/*", async () => {
        throw new LedgerError("NotFound", "no such API method");
      });
    },
    { prefix: "/api" }
  );

  // Tells the frontend which backend it was deployed with; see createLedger().
  app.get("/ledger.json", async () => ({ backend: "sqlite", apiUrl: "/api" }));

  // The page itself carries a content security policy; these cannot be set from there.
  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "same-origin");
  });

  if (opts.staticDir) {
    await app.register(fastifyStatic, { root: resolve(opts.staticDir) });
    // Client-side routes all start from index.html.
    app.setNotFoundHandler((req, reply) =>
      // A script missing after an upgrade must not be answered with a page.
      req.method === "GET" && !req.url.startsWith("/_app/") ? reply.sendFile("index.html") : reply.code(404).send()
    );
  }
  return app;
}
