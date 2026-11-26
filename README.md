# Hattingh Inventory

Phone-friendly inventory for Hattingh clients. A client registers, takes a photo of each item, gets the next sticker number (1, 2, 3…), and can download a PDF hard copy. Deleted numbers are not reused. Each client only sees their own list.

**Test link:** https://inventory.178-104-8-92.sslip.io/

This is a **test app**, hosted as a separate service on the existing Hetzner server (`riaan-apps-1`). It does not change www.hattinghgolf.com, the member app, rentals, housefile, or Colbyn CRM.

## How a client uses it

1. Open the link and tap **Register**. Enter a name, email and password (at least 8 characters).
2. Tap **Take photo** and photograph the item.
3. The next number appears large on screen — put that sticker on the item.
4. Optionally type a name or notes, then take the next photo.
5. In the menu: **Download PDF (hard copy)**, CSV, or a full backup.

The same login works on another phone. Search finds items by number or name.

## Admin

An admin login can open the client register (name, email, item count, next number). Credentials are stored only in:

- `/workspace/hattingh-inventory-admin.txt` (this computer)
- `/root/hattingh-inventory-admin-password.txt` on the server

Do not put the password in chat.

## Where data is stored

SQLite and photos on the Hetzner server:

| What | Where |
|---|---|
| Code | `/opt/hattingh-inventory` |
| Data (SQLite, including photos) | `/var/lib/hattingh-inventory` |
| Service | `hattingh-inventory.service` (user `inventory`), `127.0.0.1:43150` |
| Env | `/etc/hattingh-inventory.env` (root-only) |
| Caddy | `inventory.178-104-8-92.sslip.io` |

Passwords are hashed (bcrypt). Lists persist across phones and server reboots. Disk is shared with the other apps on this 38 GB volume; there was about 29 GB free when this was set up. Back up by downloading the JSON backup from the menu, or by copying `/var/lib/hattingh-inventory`.

No DNS at Domains.co.za was changed. The hostname uses sslip.io (it maps to the server IP). For a later name such as `inventory.hattinghgolf.com`, an A record to `178.104.8.92` and a Caddy site block would be needed.

## Local preview

```bash
cp .env.example .env   # set JWT_SECRET and optional ADMIN_EMAIL / ADMIN_PASSWORD
npm install
npm start              # http://127.0.0.1:43150/  (or PORT from env)
```

Without `DATABASE_URL`, the app uses SQLite at `DATABASE_PATH` (default `./data/inventory.sqlite`).
