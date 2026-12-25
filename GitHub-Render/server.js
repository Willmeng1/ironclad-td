import express from "express";
import http from "node:http";
import crypto from "node:crypto";
import { Server } from "socket.io";
import { createAccountStore, hashPassword, verifyPassword } from "./account-store.js";
import { installMultiplayer } from "./room-engine.js";

const app = express();
const server = http.createServer(app);
const io = new Server(server, { perMessageDeflate: { threshold: 1024 } });
let accounts;
async function connectAccounts() {
  try {
    accounts = await createAccountStore();
    console.log(`Account storage: ${accounts.mode}`);
    if (!process.env.DATABASE_URL) console.warn("DATABASE_URL is not set. Local account files are not durable on Render.");
  } catch (error) {
    console.error("Account database could not be initialized. Check DATABASE_URL and database access.");
    // Only print recognized error codes: database errors can contain credentials.
    const hints = {
      ERR_INVALID_URL: "DATABASE_URL is not a valid connection URL.",
      "28P01": "Database authentication failed. Check the database password and session-pooler username.",
      "28000": "Database authentication was rejected. Check the session-pooler connection details.",
      "3D000": "The database name in DATABASE_URL was not found.",
      "42501": "The database user lacks permission to create the account tables.",
      ENOTFOUND: "Database hostname could not be found. Check the session-pooler address.",
      EAI_AGAIN: "Database hostname lookup failed temporarily.",
      ECONNREFUSED: "The database refused the connection. Check the pooler host and port.",
      ECONNRESET: "The database connection was interrupted.",
      ETIMEDOUT: "The database connection timed out.",
      SELF_SIGNED_CERT_IN_CHAIN: "The database TLS certificate chain could not be verified.",
      UNABLE_TO_VERIFY_LEAF_SIGNATURE: "The database TLS certificate could not be verified.",
      ERR_TLS_CERT_ALTNAME_INVALID: "The database TLS certificate does not match the host.",
    };
    const code = Object.hasOwn(hints, error?.code) ? error.code : "UNKNOWN";
    console.error(`Database error code: ${code}. ${hints[code] || "Check the database settings and connection."}`);
    setTimeout(connectAccounts, 15000).unref();
  }
}
connectAccounts();
const sessions = new Map();
const sessionToken = req => (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
// Revocation only needs the session map, even while storage reconnects.
app.post("/api/auth/logout", (req, res) => {
  sessions.delete(sessionToken(req));
  res.set("Cache-Control", "no-store").json({ signedOut: true });
});
app.use("/api/auth", (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (accounts) return next();
  res.status(503).json({ error: "Account service reconnecting. Try again shortly or play as guest." });
});
const rooms = new Map();
app.use(express.json({ limit: "1mb" }));
app.get("/privacy", (_req, res) => {
  res.set("Cache-Control", "no-cache");
  if (accounts?.mode === "PostgreSQL") res.set("X-Ironclad-Accounts", "persistent");
  res.sendFile("privacy.html", { root: process.cwd() });
});
// Keep operational notes, provisioning scripts and server files out of public downloads.
app.use("/assets", express.static("assets"));
app.get("/", (_req, res) => res.sendFile("index.html", { root: process.cwd() }));
app.get(["/index.html", "/privacy.html", "/styles.css", "/mobile-layout.css",
  "/game.js", "/stage-maps-v3.js", "/simulation-rules.js"], express.static(process.cwd()));

const freshSave = (username) => ({ username, abilities: [], orders: [], level: 1, xp: 0, gems: 0, metaCoins: 0, unlockedLevel: 1, towerLevels: {}, equipped: ["dart", "ice", "spark", "sniper", "venom"], discoveredMobs: [], daily: {} });
function signedIn(key, user) {
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, { key, salt: user.credential.salt });
  return { username: user.save.username, profileId: user.credential.id, token, saveData: user.save };
}
const sessionFor = req => sessions.get(sessionToken(req));

app.post("/api/auth/signup", async (req, res) => {
  const username = String(req.body?.username || "").trim(); const password = String(req.body?.password || "");
  if (username.length < 3 || password.length < 4) return res.status(400).json({ error: "Username or password is too short." });
  const save = { ...freshSave(username), revision: 0, username, gems: 0, metaCoins: 0 };
  const key = username.toLowerCase();
  const user = { credential: hashPassword(password), save };
  try {
    if (!await accounts.create(key, user)) return res.status(409).json({ error: "That username is already taken." });
  } catch { console.error("Account creation failed."); return res.status(503).json({ error: "Could not save your account. Please try again." }); }
  res.json(signedIn(key, user));
});
app.post("/api/auth/login", async (req, res) => {
  const key = String(req.body?.username || "").trim().toLowerCase();
  let user;
  try { user = await accounts.get(key); }
  catch { console.error("Account lookup failed."); return res.status(503).json({ error: "Account storage is temporarily unavailable." }); }
  if (!user || !verifyPassword(String(req.body?.password || ""), user.credential)) return res.status(401).json({ error: "Incorrect username or password." });
  res.json(signedIn(key, user));
});
app.get("/api/auth/me", async (req, res) => {
  const { key, salt } = sessionFor(req) || {};
  if (!key) return res.status(401).json({ error: "Not signed in." });
  try {
    const user = await accounts.get(key);
    if (!user || user.credential.salt !== salt) return res.status(401).json({ error: "Not signed in." });
    res.json({ username: user.save.username, profileId: user.credential.id, saveData: user.save });
  } catch { console.error("Account lookup failed."); res.status(503).json({ error: "Account storage is temporarily unavailable." }); }
});
app.post("/api/auth/save", async (req, res) => {
  const { key, salt } = sessionFor(req) || {};
  if (!key) return res.status(401).json({ error: "Not signed in." });
  let user;
  const { revision, operation, saveData } = req.body || {};
  if (!Number.isSafeInteger(revision) || revision < 0 || typeof operation !== "string" || !operation || operation.length > 80 || !saveData || Array.isArray(saveData) || typeof saveData !== "object")
    return res.status(409).json({ error: "Update the game and sign in again before saving." });
  try { user = await accounts.save(key, saveData, revision, operation, salt); }
  catch { console.error("Progress save failed."); return res.status(503).json({ error: "Could not save your progress. Please try again." }); }
  if (user?.conflict) return res.status(409).json({ error: "A newer save exists." });
  if (!user || user.credential.salt !== salt) return res.status(401).json({ error: "Not signed in." });
  res.json({ username: user.save.username, profileId: user.credential.id, saveData: user.save });
});
app.post("/api/auth/heartbeat", async (req, res) => {
  const { key, salt } = sessionFor(req) || {};
  if (!key) return res.sendStatus(401);
  try {
    const user = await accounts.get(key);
    if (!user || user.credential.salt !== salt) return res.sendStatus(401);
    res.json({ revision: user.save.revision ?? 0 });
  } catch { res.sendStatus(503); }
});


// Only the current authenticated account can be removed. Matching the
// credential generation protects a newly registered owner of the same name.
app.post("/api/auth/delete", async (req, res) => {
  const session = sessionFor(req);
  const expired = () => res.status(401).json({ error: "Sign in again before deleting this account." });
  if (!session) return expired();
  const { key, salt } = session;
  const now = Date.now();
  if (session.retryAt > now) return res.status(429).json({ error: "Wait a moment before trying again." });
  session.retryAt = now + 1500;
  try {
    const user = await accounts.get(key);
    if (user?.credential.salt !== salt || sessionFor(req) !== session) return expired();
    if (typeof req.body?.password !== "string" || !verifyPassword(req.body.password, user.credential)) {
      return res.status(403).json({ error: "Incorrect password. Your account is unchanged." });
    }
    if (!await accounts.deleteAccount(key, salt)) return expired();
    for (const [token, entry] of sessions) {
      if (entry.key === key && entry.salt === salt) sessions.delete(token);
    }
    res.json({ deleted: true });
  } catch {
    res.status(503).json({ error: "Could not confirm deletion. Check your connection and try signing in again." });
  }
});

const tickRooms = installMultiplayer(io, rooms);
setInterval(tickRooms, 20).unref();

const port = Number(process.env.PORT || 3002);
server.listen(port, "0.0.0.0", () => console.log(`Server is running on port ${port}`));

export { server, rooms };
