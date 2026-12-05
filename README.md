# Hattingh Inventory

Phone-friendly inventory for Hattingh clients. A client registers, takes a photo of each item, gets the next sticker number (1, 2, 3…), and can download a PDF hard copy. You can keep more than one named list, for example **Office** and **House**. Each list numbers from 1 on its own, and deleted numbers in that list are not reused. Each client only sees their own lists.

**Test link:** https://inventory.178-104-8-92.sslip.io/

This is a **test app**, hosted as a separate service on the existing Hetzner server (`riaan-apps-1`). It does not change www.hattinghgolf.com, the member app, rentals, housefile, or Colbyn CRM.

## How a client uses it

1. Open the link and tap **Register**. Enter a name, email and password (at least 8 characters). The first page shows your folders, with no photos yet. You start with a folder called **My Inventory**.
2. Tap a folder to open it and see its numbered photos. Use **Back to folders** to return to the folder page.
3. On the folder page, tap **New folder** to add a place such as Office or House. Inside a folder you can **Rename** or **Delete folder** (with confirmation). You must keep at least one folder.
4. Inside a folder, tap **Take photo** and photograph the item. The next number for that folder appears large on screen — put that sticker on the item.
5. Optionally type a name or notes, then take the next photo.
6. In the menu, while a folder is open: **Download PDF (hard copy)**, CSV, or a full backup of that folder. The PDF title includes the folder name.
7. For insurance, open an item and optionally add a replacement value in Rand, plus brand, serial number and purchase date if you have them. Leave them blank if you don't. On the folders page, or in the menu, tap **Insurance file (King Price)** for a printable PDF with photos, details, values and a total. There is also an Excel-friendly CSV. You can make one file for the open folder, or one file for all folders. This is a personal inventory — it is not an official King Price form, and it does not use their logo. Admin can download the same file for any client.

The same login works on another phone. Search finds items by number or name in the open list.

## Admin

An admin login opens a folder for each client (name, email, number of lists and items). Opening a client shows their folders (no photos). Opening a folder shows the numbered items and photos, read-only. Admin can download that list’s PDF or CSV, but cannot change another client’s items. Credentials are stored only in:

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
