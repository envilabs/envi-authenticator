// The sync server: a post office for locked boxes. It knows how many codes someone has and when they changed, and
// nothing about what they are.
import { person } from "./auth";

export type Env = { DB: D1Database; LIMIT: RateLimit; AUTH_URL: string; AUTH_API_URL: string; ADMIN?: Admin };
/** The Envi admin page, which counts new accounts. It is never told who made one, and only production has it. */
type Admin = { accountCreated(service: "authenticator"): Promise<void> };

const MOST_ITEMS = 5000;
const MOST_AT_ONCE = 50;
const PAGE = 200;
const LONGEST_ITEM = 16_000;
const LONGEST_BODY = 1_000_000;
const JOIN_LIFE = 10 * 60_000;
const MOST_JOINS = 5;

class Problem extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}
const wrong = () => new Problem(400, "bad_request");

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const ID = /^[0-9a-f]{32}$/;
function id(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) throw wrong();
  return value;
}
function sealed(value: unknown, longest = LONGEST_ITEM): string {
  if (typeof value !== "string" || !value.length || value.length > longest || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw wrong();
  return value;
}
function whole(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw wrong();
  return value as number;
}

async function body(request: Request): Promise<Record<string, unknown>> {
  // Counted while reading, because the length a caller claims can be missing or wrong.
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of request.body ?? []) {
    size += part.length;
    if (size > LONGEST_BODY) throw new Problem(413, "too_large");
    parts.push(part);
  }
  try {
    const value = JSON.parse(await new Blob(parts).text());
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw wrong();
}

type Account = { name: string; recovery: string; password: string | null; password_on: number; place: number };

async function account(env: Env, user: string, name?: string): Promise<Account> {
  const found = await env.DB.prepare(`SELECT name, recovery, password, password_on, place FROM accounts WHERE user_id = ?`).bind(user).first<Account>();
  if (!found) throw new Problem(404, "not_set_up");
  // Someone started over on another computer. This one must not mix its codes in.
  if (name !== undefined && found.name !== name) throw new Problem(409, "started_over");
  return found;
}

// --- accounts ----------------------------------------------------------------------

async function start(env: Env, user: string, request: Request) {
  const given = await body(request);
  const made = await env.DB.prepare(`INSERT INTO accounts (user_id, name, recovery, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .bind(user, id(given.name), sealed(given.recovery, 500), Date.now()).run();
  if (!made.meta.changes) throw new Problem(409, "already_set_up");
  await env.ADMIN?.accountCreated("authenticator").catch(() => console.error("the admin page didn't take an event"));
  return json({}, 201);
}

async function changeRecovery(env: Env, user: string, request: Request) {
  const given = await body(request);
  await account(env, user, id(given.name));
  await env.DB.prepare(`UPDATE accounts SET recovery = ? WHERE user_id = ? AND name = ?`).bind(sealed(given.recovery, 500), user, given.name).run();
  return json({});
}

/** Turns opening with the Envi password on or off. Turned on without a lock, it waits for a device to send one. */
async function changePassword(env: Env, user: string, request: Request) {
  const given = await body(request);
  await account(env, user, id(given.name));
  if (typeof given.on !== "boolean") throw wrong();
  const lock = given.on && given.password !== undefined ? sealed(given.password, 500) : null;
  await env.DB.prepare(`UPDATE accounts SET password = ?, password_on = ? WHERE user_id = ? AND name = ?`).bind(lock, given.on ? 1 : 0, user, given.name).run();
  return json({});
}

/** Deletes everything this person has here. */
async function erase(env: Env, user: string) {
  await env.DB.batch(["items", "joins", "accounts"].map((table) => env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(user)));
  return json({});
}

// --- items -------------------------------------------------------------------------

type Item = { id: string; version: number; sealed: string; place: number };

async function changesSince(env: Env, user: string, url: URL) {
  const asked = url.searchParams.get("since");
  if (!asked) throw wrong();
  const since = whole(Number(asked));
  const { place } = await account(env, user, id(url.searchParams.get("name")));
  const { results } = await env.DB.prepare(`SELECT id, version, sealed, place FROM items WHERE user_id = ? AND place > ? ORDER BY place LIMIT ?`)
    .bind(user, since, PAGE + 1).all<Item>();
  const more = results.length > PAGE;
  // Items sent together share a place, so a page never stops halfway through one.
  const cut = results.at(-1)?.place;
  const items = more ? results.filter((item) => item.place !== cut) : results;
  return json({ items: items.map(({ id, version, sealed }) => ({ id, version, sealed })), place: more ? items.at(-1)!.place : Math.max(place, cut ?? 0), more });
}

/** Saves each item only if it replaces the version its sender last saw. The rest come back as refused. */
async function save(env: Env, user: string, request: Request) {
  const given = await body(request);
  const name = id(given.name);
  if (!Array.isArray(given.items) || !given.items.length || given.items.length > MOST_AT_ONCE) throw wrong();
  const items = given.items.map((item) => ({ id: id(item?.id), base: whole(item.base), version: whole(item.version), sealed: sealed(item.sealed) }));
  if (items.some((item) => item.version <= item.base) || new Set(items.map((item) => item.id)).size !== items.length) throw wrong();
  await account(env, user, name);

  const [, ...saved] = await env.DB.batch([
    env.DB.prepare(`UPDATE accounts SET place = place + 1 WHERE user_id = ? AND name = ?`).bind(user, name),
    ...items.map((item) =>
      item.base === 0
        ? env.DB.prepare(
            `INSERT INTO items (user_id, id, version, sealed, place) SELECT a.user_id, ?, ?, ?, a.place FROM accounts a
             WHERE a.user_id = ? AND a.name = ? AND (SELECT count(*) FROM items WHERE user_id = a.user_id) < ${MOST_ITEMS} ON CONFLICT DO NOTHING`,
          ).bind(item.id, item.version, item.sealed, user, name)
        : env.DB.prepare(
            `UPDATE items SET version = ?, sealed = ?, place = a.place FROM accounts a
             WHERE a.user_id = ? AND a.name = ? AND items.user_id = a.user_id AND items.id = ? AND items.version = ?`,
          ).bind(item.version, item.sealed, user, name, item.id, item.base),
    ),
  ]);
  const refused = items.filter((_, index) => !saved[index]!.meta.changes);
  if (refused.some((item) => item.base === 0)) {
    const { count } = (await env.DB.prepare(`SELECT count(*) AS count FROM items WHERE user_id = ?`).bind(user).first<{ count: number }>())!;
    if (count >= MOST_ITEMS) throw new Problem(422, "too_many_codes");
  }
  return json({ refused: refused.map((item) => item.id) });
}

// --- new computers -----------------------------------------------------------------

async function join(env: Env, user: string, request: Request) {
  const given = await body(request);
  await account(env, user);
  const now = Date.now();
  await env.DB.prepare(`DELETE FROM joins WHERE user_id = ? AND expires_at <= ?`).bind(user, now).run();
  // The newest request is the one someone is looking at, so it pushes out the oldest.
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO joins (user_id, id, proof, expires_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`).bind(user, id(given.id), sealed(given.proof, 500), now + JOIN_LIFE),
    env.DB.prepare(`DELETE FROM joins WHERE user_id = ?1 AND id NOT IN (SELECT id FROM joins WHERE user_id = ?1 ORDER BY expires_at DESC LIMIT ${MOST_JOINS})`).bind(user),
  ]);
  return json({}, 201);
}

async function waiting(env: Env, user: string) {
  const { results } = await env.DB.prepare(`SELECT id, proof FROM joins WHERE user_id = ? AND answer IS NULL AND expires_at > ? ORDER BY expires_at DESC`).bind(user, Date.now()).all();
  return json({ joins: results });
}

async function answer(env: Env, user: string, join: string, request: Request) {
  const given = await body(request);
  await account(env, user, id(given.name));
  const done = await env.DB.prepare(`UPDATE joins SET answer = ? WHERE user_id = ? AND id = ? AND answer IS NULL AND expires_at > ?`)
    .bind(sealed(given.answer, 500), user, join, Date.now()).run();
  if (!done.meta.changes) throw new Problem(404, "expired");
  return json({});
}

/** Asked every few seconds by the new computer. It deletes the request once it has the key. */
async function collect(env: Env, user: string, join: string) {
  const found = await env.DB.prepare(`SELECT answer FROM joins WHERE user_id = ? AND id = ? AND expires_at > ?`).bind(user, join, Date.now()).first<{ answer: string | null }>();
  if (!found) throw new Problem(404, "expired");
  return json({ answer: found.answer });
}

async function forget(env: Env, user: string, join: string) {
  await env.DB.prepare(`DELETE FROM joins WHERE user_id = ? AND id = ?`).bind(user, join).run();
  return json({});
}

// --- routes ------------------------------------------------------------------------

async function route(env: Env, request: Request): Promise<Response> {
  const url = new URL(request.url);
  const routeKey = `${request.method} ${url.pathname}`;
  if (routeKey === "GET /health") {
    await env.DB.prepare(`SELECT 1`).first();
    return json({ ok: true });
  }
  const user = await person(env, request);
  if (!user) throw new Problem(401, "sign_in");
  if (!(await env.LIMIT.limit({ key: user })).success) throw new Problem(429, "slow_down");

  switch (routeKey) {
    case "GET /account": {
      const { name, recovery, password, password_on } = await account(env, user);
      return json({ name, recovery, password, passwordOn: !!password_on });
    }
    case "POST /account": return start(env, user, request);
    case "PUT /account/recovery": return changeRecovery(env, user, request);
    case "PUT /account/password": return changePassword(env, user, request);
    case "DELETE /account": return erase(env, user);
    case "GET /items": return changesSince(env, user, url);
    case "POST /items": return save(env, user, request);
    case "GET /joins": return waiting(env, user);
    case "POST /joins": return join(env, user, request);
  }
  const joinId = /^\/joins\/([0-9a-f]{32})$/.exec(url.pathname)?.[1];
  if (joinId && request.method === "GET") return collect(env, user, joinId);
  if (joinId && request.method === "PUT") return answer(env, user, joinId, request);
  if (joinId && request.method === "DELETE") return forget(env, user, joinId);
  throw new Problem(404, "not_found");
}

// What the Envi admin page reads, over a private service binding: totals only, never whose. It has no public address,
// because only the default export below answers the internet.
export const Counts = {
  async fetch(_: Request, env: Env): Promise<Response> {
    // Removed codes can't be told apart, because everything here is locked.
    return json(await env.DB.prepare(`SELECT (SELECT count(*) FROM accounts) AS people, (SELECT count(*) FROM items) AS codes`).first());
  },
};

export default {
  async fetch(request, env) {
    try {
      return await route(env, request);
    } catch (e) {
      if (e instanceof Problem) return json({ code: e.code }, e.status);
      // Never the request itself: it carries a sign-in.
      console.error(e instanceof Error ? e.message : "unknown problem");
      return json({ code: "problem" }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
