# HaatNoksha

A colorful marketplace for handmade products from Bangladesh. Buyers can find products, place cash-on-delivery orders and track delivery. Sellers manage listings, stock and fulfillment. An admin approves seller applications and publishes listings.

Admins can remove an active seller from Moderation. Removal disables the seller account and takes all of its products off the storefront. Existing buyer order history remains available.

## Technology stack

| Area | Implementation |
| --- | --- |
| Frontend | Server-rendered HTML and plain CSS. CSS Grid, Flexbox, and media queries support responsive layouts, with sticky navigation and footer. |
| Backend | JavaScript ES modules on Node.js 24 or later. The built-in `node:http` module handles routes, form submissions, and static assets. |
| Database | SQLite via the built-in `node:sqlite` module. The database stores users, sessions, carts, products, orders, and order items. |
| Authentication | Passwords hashed with `scrypt`, cookie-based sessions, CSRF tokens on forms, and server-side access checks for buyers, sellers, and admins. |
| Checkout | Cash on delivery. One checkout creates an order for each seller and updates stock in a single transaction. |
| Images | The logo, hero image, and bundled demo artwork were generated with ImageGen. Sellers can provide a public HTTPS URL for a product photo. |
| Testing | The built-in `node:test` runner exercises the marketplace through HTTP using an isolated SQLite database. |
| Deployment | GitHub hosts the source code. The included Dockerfile runs the app on Node.js with a writable volume for SQLite. |

By default, the app creates `data/market.sqlite` when it first starts. Set `DATA_DIR` to use a different directory. The built-in demo catalog is created at startup when enabled. Extra accounts, listings, and photo URLs added to a local database are specific to that installation.

## Run locally

Install Node.js 24 or later. Run `npm ci` to install the hosted database client and enable both integration tests. The local SQLite server can also run without installing packages.

PowerShell

```powershell
$env:DEMO_CATALOG = '1'
npm.cmd start
```

Bash

```bash
DEMO_CATALOG=1 npm start
```

Open http://localhost:3000. The optional demo catalog adds three sample products to an empty demo seller account. Register a buyer account to try checkout. To try the seller flow, register a seller account, approve it in the admin dashboard, submit a listing, then publish the listing as admin.

Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before startup to create the initial admin account. Supply a unique password through your environment or deployment secret manager. The bootstrap variables create the account if it does not exist. Changing them does not reset an existing password.

## Verify

Run `npm test` (or `npm.cmd test` in PowerShell). The integration tests exercise moderation, search, concurrent checkout for the last item, seller isolation, and order tracking with both the built-in SQLite adapter and the Turso client backed by a local test file.

### Checkout behavior

A cart can contain products from multiple sellers. Checkout reads the current cart and stock inside one write transaction, creates a separate order for each seller, decrements inventory, and clears the cart together. When two buyers attempt to buy the last unit, the second attempt receives an out-of-stock response. Completed orders retain snapshots of the item names and prices at checkout.

## Deploy

Use a Node.js service or Docker host that supports a persistent volume and HTTPS. Run a single app instance with local persistent storage.

| Environment variable | Purpose |
| --- | --- |
| `PORT` | HTTP port, default `3000` |
| `DATA_DIR` | Writable persistent storage directory, default `data` |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Initial moderation account |
| `COOKIE_SECURE` | Set to `1` behind HTTPS |
| `DEMO_CATALOG` | Set to `1` to seed demo products, leave off for a fresh store |

Docker example for local use

```bash
docker build -t haatnoksha .
docker run --rm -p 3000:3000 -v haatnoksha-data:/app/data -e DEMO_CATALOG=1 haatnoksha
```

For a hosted deployment, mount a persistent volume at `/app/data` when using the Dockerfile, ensure it is writable by the container user, and configure HTTPS through the host. Use `/health` for the HTTP health check and regularly back up the database using SQLite-aware backups. Keep test data on a separate deployment or volume.

Sellers can paste a public HTTPS photo link or upload a JPG or PNG up to 1 MB. An uploaded photo takes priority and is stored in the same database as the listing. Removing it restores the URL photo if present. Photo changes send the listing back for review. The app supports cash on delivery and manual fulfillment updates.

### Vercel with Turso

1. Create a fresh SQLite snapshot using SQLite's backup API or `VACUUM INTO` on the current database. Keep the database file private. It contains account and order records.
2. Import the snapshot into a new private Turso database using [Turso's SQLite import workflow](https://docs.turso.tech/cli/db/import). Verify the imported user, product, and order counts before deployment. Use a separate database for preview deployments that need write access.
3. Import this repository into Vercel as a Node.js project using Node.js 24. Vercel detects the root `server.ts` entry point. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the project's production environment before deploying. The hosted app uses secure cookies and the imported database for both reads and writes.
4. Verify the storefront, sign-in, and a test order on the deployed URL. Keep the same production database configured across redeployments.

Set `HOSTED_ADMIN_PASSWORD` as a Production secret in Vercel before deploying. Choose a unique password of 16 to 128 characters. On startup, the app updates the imported admin account's password and revokes its sessions if the password changed. The default account is `admin@haatnoksha.local`; set `HOSTED_ADMIN_EMAIL` if your imported admin uses a different email. Local demo reseeding and local admin bootstrap are skipped when using Turso. Product images continue to load from their existing URLs.

## Repository structure

| Path | Purpose |
| --- | --- |
| `server.mjs` | Local and Docker HTTP entry point |
| `server.ts` | Vercel HTTP entry point |
| `src/marketplace.mjs` | Marketplace routes, page rendering, catalog setup, and order workflows |
| `src/database/client.mjs` | SQLite and Turso connections, queries, and transactions |
| `public/` | Stylesheets and product, brand, and homepage images |
| `test/` | Marketplace integration tests |

Start at the server entry point, then follow the request handler into the marketplace module and database client.
