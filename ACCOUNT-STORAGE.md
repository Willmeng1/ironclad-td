# Account storage

Accounts and progress are saved on every successful signup and progress-save request. Sessions are temporary: after a server restart, players need to log in again.

## Supabase / PostgreSQL

Set `DATABASE_URL` to the private Supabase Session pooler connection string in the Render service's environment settings. Substitute the database password, URL-encoding any special characters. The server connects with TLS and creates `ironclad_private.accounts` on startup. This private schema must not be exposed through Supabase's Data API. If the configured database is unreachable at startup, the game stays available for guests. Account requests return HTTP 503 while the server retries database initialization every 15 seconds. The server never redirects these writes to local file storage. Keep the connection string private and never commit it to GitHub.

If the Supabase certificate is not trusted by Node's default certificate store, download the server root certificate from Supabase's Database Settings and set its full PEM text as `SUPABASE_DB_CA_CERT` in Render. Certificate and hostname verification remain enabled. The CA variable accepts either actual newlines or literal `\n` separators.

The database starts empty: existing local accounts are not imported automatically. Accounts already lost from Render's temporary filesystem cannot be recovered through this setup. Supabase Free projects can pause after inactivity and are subject to free-plan limits; plan backups accordingly.

## Progress recovery

Deploy the new web client and server together, including room-engine.js, before updating iOS. Older clients need a refresh or update to send versioned saves and participate in stage voting. The database role must be able to add the previous_save column on first startup.

Each accepted change advances a revision and preserves one previous save. Repeating the most recent operation after a lost response is safe. A stale revision returns HTTP 409. The device keeps pending account saves under td-outbox followed by the account name. When sign-in finds a conflicting revision it archives the pending changes on that device and loads the cloud save. There is no automatic merge. Solo checkpoints are local to a device and profile. Clearing app or browser storage removes pending local changes and checkpoints.

## Local file mode

When `DATABASE_URL` is not set, the default database is `~/.ironclad-td/accounts.json`, outside the publicly served game directory. Passwords are salted and hashed with scrypt in both modes. File writes use an atomic replacement, and the previous database is retained as `accounts.json.bak`. Back up this directory to protect accounts against disk failure or deletion. Keep both files private. Local file mode is not persistent on a free Render web service.

Set `IRONCLAD_ACCOUNT_FILE` to an absolute private path to override storage, including for isolated tests. Never point it inside the public game directory. Run only one server process against each database. A malformed database stops startup instead of silently resetting accounts.

Accounts lost before persistent storage was added cannot be recovered from this database. Browser-cached progress, if still present, must be recovered separately; creating a replacement account does not automatically restore it.
