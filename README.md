# RT Food Portal

A lightweight group-ordering site designed for Tailscale Funnel. Customers do **not** log in. They browse the menu, build a cart, enter their names, and choose **Cash** or **Online payment**. Cash orders do not need screenshots; online orders require a payment screenshot. All orders begin **Awaiting review** until the administrator confirms or rejects them. No automatic payment verification is performed.

For the Cloudflare setup, GitHub access, data transfer, and cutover, see [Cloudflare deployment](CLOUDFLARE.md). The sections below describe the Windows installation.

This repository contains the application source. Live menus, orders, receipts, and historical import artifacts are stored separately. A fresh checkout needs a `data/menu.json` from your own menu or backup to start taking orders locally.

## Links and access

- Run `tailscale funnel status` to find the Windows storefront URL. Append `/admin` to open the admin login.
- Set `ADMIN_USER` and `ADMIN_PASSWORD` in the Windows server environment before sharing the portal. An existing Windows installation can also read its administrator settings from `%LOCALAPPDATA%\RTFoodPortal\windows-admin.json`.

## Run locally

The Windows server requires Node.js 20+ and uses built-in modules. Cloudflare development requires Node.js 22.12+ and the dev dependencies in the lockfile.

```powershell
cd F:\scratch\rt-food-portal
npm.cmd test
npm.cmd start
```

Then open `http://127.0.0.1:8765/` and `http://127.0.0.1:8765/admin`.

On Windows, `start-portal.ps1` starts a hidden copy of the server only when port 8765 is not already listening. A scheduled task can run this script at user sign-in. The Tailscale Funnel routing is stored by Tailscale itself; it does not require restarting from this script.

**On this host**, Windows Task Scheduler denied access to create a login task, so a per-user Run entry called `RTFoodPortal` was added at `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` instead. It starts the helper automatically the next time the current Windows user signs in. The current live process is already running. To remove automatic startup later, delete only the `RTFoodPortal` value from that registry key. A sleeping, shut-down or disconnected host cannot serve traffic.

## Menus and prices

- **Current restaurant: Burger Republic — Downtown, Talaat Harb**, switched December 1, 2026. Source branch: [Talabat](https://www.talabat.com/egypt/restaurant/1000446/burger-republic-downtown-talaat-harab?aid=7731). Prices were cross-checked with [EatNow's November 2026 listing and price history](https://geteatnow.app/restaurant/burger-republic), including [offers](https://geteatnow.app/restaurant/burger-republic/offers). Talabat blocks automated direct extraction (HTTP 403), and size selections are not exposed with their final prices.
- **39 priced/orderable items in 8 categories; 8 further burger variants are stored as unavailable with zero placeholder prices, and cannot enter a cart.** An admin can edit their prices and enable them once the actual size/variant is confirmed. For some burgers, only a standard/single price is verified; bigger sizes and options are not included. Offers and prices can depend on delivery area and may change. Check with the restaurant before collecting payments. This independent group-order portal is not affiliated with Burger Republic or Talabat.
- The previous Ibn Al Sham menu is backed up at `data/menu-before-burger-republic-20261201.json`, and the earlier El Ma3alem menu at `data/menu-before-ibnalsham-20261129.json`. Existing orders and payment screenshots were not altered. Changing menus does not delete past orders.
- The customer page initially shows up to 42 dishes and has a **Show more dishes** button. Search and category filters cover the full orderable catalog.
- Admin **Manage menu** supports search and pagination; unsaved changes are held in memory until clicking **Save menu changes**.
- The mobile storefront opens directly to the menu. The original promotional hero, decorative callout, and emoji icons have been removed to make ordering quicker.
- Checkout on mobile is a full-height, scrollable drawer. It opens without focusing a text input (so the keyboard does not jump open), uses 16px text inputs to avoid iOS input-focus zoom, and follows the visible viewport when the keyboard is shown. Payment choices and the Close control have full-width, touch-friendly styling. The storefront viewport explicitly disables manual zoom as requested; this reduces accessibility for visitors who rely on pinch-to-zoom.
- The customer header/footer, admin login/sidebar, and browser icon use `public/brand-logo-v2.webp`, a transparent, compact version of the supplied ASU Racing Team artwork. The earlier `brand-logo.png` had a file-format/rendering problem, so the corrected asset has a new URL to avoid stale browser caches.
- `data/menu.json` holds the full editable catalog. The admin **Manage menu** tab can change item names/prices, add or remove items and categories, mark items unavailable, change payment instructions, and import/export the full menu as JSON.
- **Before sharing the portal for actual payments**, set your exact payment instructions in the admin menu editor. No payment account, phone or wallet number was provided, so the initial instructions deliberately do not invent a recipient.
- Admin modifications are saved on disk and reflected on the storefront on page reload. The server calculates totals from the current menu, ignoring prices supplied by a customer's browser.
- `node scripts/publish-burger-republic-menu.js` validates and publishes this December 1 catalog while backing up the previous menu and preserving orders/proofs. It is a one-day snapshot, not a scheduled price updater. Earlier Ibn Al Sham import scripts and data archives remain for historical use; do not run their publisher unless intentionally restoring that old menu.

## Data and privacy

All data is local on the hosting PC. Orders are stored in `data/orders.json` and screenshots in `data/receipts/`. The `/api/admin/orders/.../proof` endpoint serves private screenshots to logged-in administrators. Ask submitters to crop or conceal bank balances, transaction IDs, and other sensitive details that are not needed to verify payment.

The admin order list shows a payment method column. Cash orders are labeled **Cash due**, and their expanded view says **No screenshot required** with a **Cash received · confirm** action. Online orders are labeled **Review proof** and show the uploaded private screenshot on expansion. Orders from older versions with no `paymentMethod` recorded are treated as online orders. The server never creates a screenshot file for cash orders.

### Starting a new ordering session

In **Admin → Orders**, click **Clear all orders** beside **Refresh orders**. A confirmation dialog shows the total number of orders (regardless of the selected status filter) and requires typing **CLEAR** before the permanent delete button becomes available. This removes **all existing orders**, including confirmed and rejected orders, and deletes their referenced payment screenshots. The menu, admin settings, and payment choices remain unchanged. The server rejects the request if new orders have arrived since the dialog was opened; refresh and retry in that case. **There is no undo or automatic backup of deleted orders**. Use a separate manual backup if you need history. After clearing, new customer orders start a fresh queue.

There is no inventory locking, notification, WhatsApp integration, payment gateway, fraud detection, database replication, or automated backup in this small version. The hosting computer must remain on, connected to the internet and signed into Tailscale for the link to remain available. Admin sessions reset after the Node process restarts. Keep a periodic backup of `data/orders.json`, `data/menu.json`, and `data/receipts/`.

## Tailscale Funnel

The host already has other services mapped to 443 and 8443–8447. RT Food Portal uses **a dedicated Funnel listener** where available, avoiding overwriting those mappings. The server listens on local loopback `127.0.0.1:8765`. To stop or modify only this Funnel mapping, inspect `tailscale funnel status` and consult `tailscale funnel --help` rather than using `tailscale funnel reset` (which could remove unrelated routes).

## Source structure

`server.js` — dependency-free Node HTTP server, admin sessions, input validation, order JSON persistence, private screenshots, editable menu endpoints. `public/` — storefront and admin dashboard. `data/menu.json` — current Burger Republic catalog. `tests/` — end-to-end API tests. `scripts/publish-burger-republic-menu.js` — validated snapshot publisher; older restaurant importers remain for archival use.
