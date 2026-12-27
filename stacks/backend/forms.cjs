// A Directus endpoint extension, mounted into Directus as-is: CommonJS, with no imports but Node's,
// since an extension's folder has no node_modules of its own.
//
// The website's contact form (cyc-seattle/csc-website#9), at /forms/contact. It emails info@ with the
// visitor as Reply-To, and keeps nothing: its limits live in this pod's memory, and are gone after an
// hour or a restart. The form is plain HTML, so each answer is a redirect to a page on the site.

// eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
const querystring = require("node:querystring");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
const crypto = require("node:crypto");

const HOUR_MS = 60 * 60 * 1000;
const PER_ADDRESS = 3;
const MAX_BODY = 64 * 1024;
const MAX_LENGTH = { first_name: 100, last_name: 100, email: 254, phone: 40, message: 5000 };
/** How hard the puzzle is, and how long a visitor has to use one: Listmonk's own numbers, for the newsletter's form. */
const PUZZLE_MAX = 300_000;
const PUZZLE_MS = 5 * 60 * 1000;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Allows `limit` calls per key in any `windowMs`. */
function limiter(limit, windowMs) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    // Forgets quiet keys now and then, so a flood of addresses can't grow the map for good.
    if (hits.size > 10_000) {
      for (const [k, times] of hits) if (times.every((t) => now - t >= windowMs)) hits.delete(k);
    }
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    hits.set(key, [...recent, now]);
    return true;
  };
}

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

/**
 * ALTCHA's puzzle, as Listmonk's library makes it (https://altcha.org): find the number that, after `salt`, hashes to
 * `challenge`. The visitor's browser solves it by itself. The key is this process's own, so a restart voids what's out.
 */
function puzzles() {
  const key = crypto.randomBytes(32);
  const sign = (challenge) => crypto.createHmac("sha256", key).update(challenge).digest("hex");
  const used = new Map();
  return {
    create(now = Date.now()) {
      // The closing & keeps the number's digits from being read as part of the time.
      const salt = `${crypto.randomBytes(12).toString("hex")}?expires=${Math.floor((now + PUZZLE_MS) / 1000)}&`;
      const challenge = sha256(salt + crypto.randomInt(PUZZLE_MAX + 1));
      return { algorithm: "SHA-256", challenge, maxNumber: PUZZLE_MAX, salt, signature: sign(challenge) };
    },
    /** Whether `answer`, the form's `altcha` field, solves a puzzle of ours that's still good. Each works once. */
    solved(answer, now = Date.now()) {
      let given;
      try {
        given = JSON.parse(Buffer.from(String(answer ?? ""), "base64").toString("utf8"));
      } catch {
        return false;
      }
      const { challenge, number, salt, signature } = given ?? {};
      if (typeof salt !== "string" || typeof signature !== "string" || !Number.isSafeInteger(number)) return false;
      const expires = Number(/\?expires=(\d+)&$/.exec(salt)?.[1] ?? 0) * 1000;
      if (expires <= now || sha256(salt + number) !== challenge) return false;
      const expected = Buffer.from(sign(challenge));
      const actual = Buffer.from(signature);
      if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return false;
      for (const [old, until] of used) if (until <= now) used.delete(old);
      if (used.has(challenge)) return false;
      used.set(challenge, expires);
      return true;
    },
  };
}

/** One line of a header, so a name can't add a header of its own. */
const oneLine = (value) => value.replace(/[\r\n]+/g, " ").trim();

/**
 * What to do with a submitted form: `drop` a bot's (it filled the hidden field), `refuse` one that's
 * incomplete, too long, or from another site, or `send` its trimmed fields.
 */
function check(form, origin, allowedOrigins) {
  if (!allowedOrigins.includes(origin)) return { outcome: "refuse", reason: "origin" };
  if (String(form.website ?? "").trim() !== "") return { outcome: "drop" };
  const fields = {};
  for (const [name, max] of Object.entries(MAX_LENGTH)) {
    const value = String(form[name] ?? "").trim();
    if (value.length > max) return { outcome: "refuse", reason: `${name} too long` };
    fields[name] = value;
  }
  if (!EMAIL.test(fields.email)) return { outcome: "refuse", reason: "email" };
  if (fields.message === "") return { outcome: "refuse", reason: "message" };
  return { outcome: "send", fields };
}

/** The email info@ gets. */
function compose(fields, to) {
  const name = oneLine([fields.first_name, fields.last_name].filter(Boolean).join(" ")) || fields.email;
  const email = oneLine(fields.email);
  return {
    to,
    replyTo: { name, address: email },
    subject: `Website message from ${name}`,
    text: [
      name,
      email,
      ...(fields.phone ? [oneLine(fields.phone)] : []),
      "",
      fields.message,
      "",
      "—",
      `Sent from the Contact Us form on the website. Reply to this email to answer ${name}.`,
    ].join("\n"),
  };
}

/** The form's fields, whether Directus parsed the body or left it. */
async function readForm(req) {
  if (req.body && typeof req.body === "object" && Object.keys(req.body).length > 0) return req.body;
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) return {};
  }
  return querystring.parse(body);
}

/** The router for `config`: `{ to, allowedOrigins, siteUrl, perIp }`. `send` sends one email. */
function routes(router, config, send, logger) {
  const byAddress = limiter(PER_ADDRESS, HOUR_MS);
  const byIp = limiter(config.perIp, HOUR_MS);
  const puzzle = puzzles();

  // The website's script asks for a puzzle from the visitor's browser, so the answer names the site's address.
  router.get("/challenge", (req, res) => {
    const origin = req.get("origin") ?? "";
    if (config.allowedOrigins.includes(origin)) res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
    res.set("Cache-Control", "no-store");
    res.json(puzzle.create());
  });

  router.post("/contact", async (req, res) => {
    const origin = req.get("origin") ?? "";
    // Back to the site the form was on, so a test copy of the site gets its own pages.
    const site = config.allowedOrigins.includes(origin) ? origin : config.siteUrl;
    const done = (page) => res.redirect(303, `${site}/contact-us/${page}`);

    // Logged without anything the visitor typed, so a check that turns people away shows.
    const refuse = (reason) => {
      logger.warn(`forms: refused a contact form message: ${reason}`);
      return done("not-sent");
    };

    const form = await readForm(req);
    const result = check(form, origin, config.allowedOrigins);
    if (result.outcome === "drop") return done("sent");
    if (!byIp(req.ip ?? "")) return refuse("too many from one IP");
    if (result.outcome === "refuse") return refuse(result.reason);
    if (!puzzle.solved(form.altcha)) return refuse("puzzle not solved");
    if (!byAddress(result.fields.email.toLowerCase())) return refuse("too many from one address");
    try {
      await send(compose(result.fields, config.to));
      return done("sent");
    } catch (error) {
      logger.error(error, "forms: couldn't send a contact form message");
      return done("not-sent");
    }
  });
}

module.exports = {
  id: "forms",
  handler: (router, { services, getSchema, env, logger }) => {
    // Written beside this file by `backend`, from its stack config.
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- Directus loads this file as CommonJS.
    const config = require("./config.json");
    const send = async (message) => {
      const mail = new services.MailService({ schema: await getSchema() });
      await mail.send({ ...message, from: { name: "CSC website", address: String(env["EMAIL_FROM"]) } });
    };
    routes(router, config, send, logger);
  },
};
module.exports.limiter = limiter;
module.exports.puzzles = puzzles;
module.exports.check = check;
module.exports.compose = compose;
module.exports.routes = routes;
