# Hattingh Inventory

Phone-friendly inventory for Hattingh clients. A client registers, takes a photo of each item, gets the next sticker number (1, 2, 3…), and can download a PDF hard copy. You can keep more than one named list, for example **Office** and **House**. Each list numbers from 1 on its own, and deleted numbers in that list are not reused. Each client only sees their own lists.

**Test link:** https://inventory.178-104-8-92.sslip.io/

This is a **test app**, hosted as a separate service on the existing Hetzner server (`riaan-apps-1`). It does not change www.hattinghgolf.com, the member app, rentals, housefile, or Colbyn CRM.

## How a client uses it

1. Open the link and tap **Register**. Enter a name, email and password (at least 8 characters). You start with a list called **My Inventory**.
2. Use **New list**, **Rename**, or **Delete list** (with confirmation) to keep separate inventories, such as Office and House. You must keep at least one list.
3. Switch lists with the tabs at the top. Tap **Take photo** and photograph the item.
4. The next number for that list appears large on screen — put that sticker on the item.
5. Optionally type a name or notes, then take the next photo.
6. In the menu: **Download PDF (hard copy)**, CSV, or a full backup of the list you have open. The PDF title includes the list name.

The same login works on another phone. Search finds items by number or name in the open list.

## Admin

An admin login opens a folder for each client (name, email, number of lists and items). Opening a client shows their lists; opening a list shows the numbered items and photos, read-only. Admin can download that list’s PDF or CSV, but cannot change another client’s items. Credentials are stored only in:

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

Passwords are hashed (bcrypt). Lists persist across phones and server reboots. Disk is shared with the other apps on this 38 GB volume; there was about 29 GB free when this was set up. Back up by downloading the JSON backup from the menu, or by copying `/var/lib/hattingh-inventory`. Existing items were moved into each client’s **My Inventory** list when multiple lists were added.

No DNS at Domains.co.za was changed. The hostname uses sslip.io (it maps to the server IP). For a later name such as `inventory.hattinghgolf.com`, an A record to `178.104.8.92` and a Caddy site block would be needed.

## Local preview

```bash
cp .env.example .env   # set JWT_SECRET and optional ADMIN_EMAIL / ADMIN_PASSWORD
npm install
npm start              # http://127.0.0.1:43150/  (or PORT from env)
```

Without `DATABASE_URL`, the app uses SQLite at `DATABASE_PATH` (default `./data/inventory.sqlite`).
