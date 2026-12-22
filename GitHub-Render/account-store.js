import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import pg from "pg";

// Outside the public game folder: account records must never be served as assets.
export const accountFile = process.env.IRONCLAD_ACCOUNT_FILE || path.join(os.homedir(), ".ironclad-td", "accounts.json");

export function loadAccounts() {
  if (!fs.existsSync(accountFile)) return new Map();
  const data = JSON.parse(fs.readFileSync(accountFile, "utf8"));
  if (data.version !== 1 || !Array.isArray(data.users)) throw new Error("Invalid account database; refusing to overwrite it.");
  return new Map(data.users);
}

export function persistAccounts(users, deleting = false) {
  fs.mkdirSync(path.dirname(accountFile), { recursive: true, mode: 0o700 });
  const temporary = `${accountFile}.${process.pid}.tmp`;
  const fd = fs.openSync(temporary, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify({ version: 1, users: [...users] }));
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  // A deletion must also retire the previous credential and saved progress.
  if (deleting) fs.copyFileSync(temporary, `${accountFile}.bak`);
  else if (fs.existsSync(accountFile)) fs.copyFileSync(accountFile, `${accountFile}.bak`);
  fs.renameSync(temporary, accountFile);
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  return { id: crypto.randomUUID(), salt, hash: crypto.scryptSync(password, salt, 64).toString("hex") };
}

export function verifyPassword(password, credential) {
  if (!credential?.salt || !credential?.hash) return false;
  const actual = crypto.scryptSync(password, credential.salt, 64);
  const expected = Buffer.from(credential.hash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

// Database credentials are read only by the server. The private schema is not
// exposed through Supabase's default public Data API.
export async function createAccountStore(databaseUrl = process.env.DATABASE_URL, createPool = (options) => new pg.Pool(options)) {
  if (!databaseUrl) {
    const users = loadAccounts();
    return {
      mode: "local file",
      async get(key) { return users.get(key); },
      async create(key, user) {
        if (users.has(key)) return false;
        users.set(key, user);
        try { persistAccounts(users); } catch (error) { users.delete(key); throw error; }
        return true;
      },
      async deleteAccount(key, salt) {
        const user = users.get(key);
        if (!user || user.credential.salt !== salt) return false;
        users.delete(key);
        try { persistAccounts(users, true); }
        catch (error) { users.set(key, user); throw error; }
        return true;
      },
      async save(key, saveData, revision, operation, salt) {
        const user = users.get(key);
        if (!user || (salt && user.credential.salt !== salt)) return null;
        const previous = user.save;
        if (operation && previous.operation === operation) return user;
        if (revision !== (previous.revision ?? 0)) return { conflict: true };
        const backup = user.previous;
        user.previous = previous;
        user.save = { ...previous, ...saveData, username: previous.username, revision: revision + 1, operation };
        try { persistAccounts(users); } catch (error) { user.previous = backup; user.save = previous; throw error; }
        return user;
      },
    };
  }

  const connection = new URL(databaseUrl);
  if (!["postgres:", "postgresql:"].includes(connection.protocol)) {
    throw Object.assign(new Error("Invalid database URL"), { code: "ERR_INVALID_URL" });
  }
  // pg can replace the SSL object when sslmode is present in the URL. Keep
  // verification enabled and supply the project's CA explicitly instead.
  for (const option of ["sslmode", "sslcert", "sslkey", "sslrootcert"]) connection.searchParams.delete(option);
  const ca = process.env.SUPABASE_DB_CA_CERT;
  const ssl = { rejectUnauthorized: true, ...(ca ? { ca: ca.replace(/\\n/g, "\n").trim() } : {}) };
  const pool = createPool({ connectionString: connection.toString(), ssl, max: 5, connectionTimeoutMillis: 8000, statement_timeout: 10000 });
  pool.on("error", () => console.error("An idle database connection was lost."));
  try {
    await pool.query("CREATE SCHEMA IF NOT EXISTS ironclad_private");
    await pool.query("REVOKE ALL ON SCHEMA ironclad_private FROM PUBLIC");
    await pool.query(`CREATE TABLE IF NOT EXISTS ironclad_private.accounts (
      username_key TEXT PRIMARY KEY,
      credential JSONB NOT NULL,
      save_data JSONB NOT NULL
    )`);
    await pool.query("ALTER TABLE ironclad_private.accounts ADD COLUMN IF NOT EXISTS previous_save JSONB");
    await pool.query("REVOKE ALL ON TABLE ironclad_private.accounts FROM PUBLIC");
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    mode: "PostgreSQL",
    async get(key) {
      const { rows } = await pool.query("SELECT credential, save_data FROM ironclad_private.accounts WHERE username_key = $1", [key]);
      return rows[0] ? { credential: rows[0].credential, save: rows[0].save_data } : null;
    },
    async create(key, user) {
      const result = await pool.query("INSERT INTO ironclad_private.accounts (username_key, credential, save_data) VALUES ($1, $2, $3) ON CONFLICT (username_key) DO NOTHING", [key, user.credential, user.save]);
      return result.rowCount === 1;
    },
    async deleteAccount(key, salt) {
      const result = await pool.query(
        "DELETE FROM ironclad_private.accounts WHERE username_key = $1 AND credential->>'salt' = $2",
        [key, salt]
      );
      return result.rowCount === 1;
    },
    async save(key, saveData, revision, operation, salt) {
      const { rows } = await pool.query(`UPDATE ironclad_private.accounts
        SET previous_save = save_data,
            save_data = (save_data || $2::jsonb) || jsonb_build_object(
              'username', save_data->'username', 'revision', $3::int + 1, 'operation', $4::text)
        WHERE username_key = $1 AND COALESCE((save_data->>'revision')::int, 0) = $3::int
          AND ($5::text IS NULL OR credential->>'salt' = $5::text)
        RETURNING credential, save_data`, [key, JSON.stringify(saveData), revision, operation, salt ?? null]);
      if (!rows.length) {
        const current = await this.get(key);
        if (!current || (salt && current.credential.salt !== salt)) return null;
        return current.save.operation === operation ? current : { conflict: true };
      }
      return { credential: rows[0].credential, save: rows[0].save_data };
    },
  };
}
