# HaatNoksha

A colorful marketplace for handmade products from Bangladesh. Buyers can find products, place cash-on-delivery orders and track delivery. Sellers manage listings, stock and fulfillment. An admin approves seller applications and publishes listings.

## Technology stack

| Area | Implementation |
| --- | --- |
| Frontend | Server-rendered HTML and plain CSS. CSS Grid, Flexbox, and media queries support responsive layouts, with sticky navigation and footer. |
| Backend | JavaScript ES modules on Node.js 24 or later. The built-in `node:http` module handles routes, form submissions, and static assets. |
| Database | SQLite via the built-in `node:sqlite` module. The database stores users, sessions, carts, products, orders, and order items. |
| Authentication | Passwords hashed with `scrypt`, cookie-based sessions, CSRF tokens on forms, and server-side access checks for buyers, sellers, and admins. |
| Checkout | Cash on delivery. A SQLite transaction creates the order, decrements stock, and clears the cart together. |
| Images | The logo, hero image, and bundled demo artwork were generated with ImageGen. Sellers can provide a public HTTPS URL for a product photo. |
| Testing | The built-in `node:test` runner exercises the marketplace through HTTP using an isolated SQLite database. |
| Deployment | GitHub hosts the source code. The included Dockerfile runs the app on Node.js with a writable volume for SQLite. |

By default, the app creates `data/market.sqlite` when it first starts. Set `DATA_DIR` to use a different directory. The built-in demo catalog is created at startup when enabled. Extra accounts, listings, and photo URLs added to a local database are specific to that installation.

## Run locally

Install Node.js 24 or later. No package install is required.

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

Run `npm test` (or `npm.cmd test` in PowerShell). The integration test starts an isolated server and database and exercises moderation, search, concurrent checkout for the last item, seller isolation and order tracking.

### Checkout behavior

A cart accepts products from one seller. Checkout reads the current cart and stock inside a SQLite write transaction, then records the order, decrements inventory and clears the cart together. When two buyers attempt to buy the last unit, the second attempt receives an out-of-stock response. Completed orders retain snapshots of the item names and prices at checkout.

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

Sellers can attach a publicly hosted HTTPS product photo. The app supports cash on delivery and manual fulfillment updates.
