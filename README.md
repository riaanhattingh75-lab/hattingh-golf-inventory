# Hattingh Golf Inventory

A phone-friendly inventory list for Hattingh Golf. Take a photo of an item, get the next number (1, 2, 3…), and put the matching sticker on the item. The list keeps the number and the photo.

**Test link:** https://riaanhattingh75-lab.github.io/hattingh-golf-inventory/

This is a **separate test site**. It does not change the main website at [www.hattinghgolf.com](https://www.hattinghgolf.com) or the member app at [hattingh-golf.onrender.com](https://hattingh-golf.onrender.com).

## How to use

1. Open the link on your phone (Chrome or Samsung Internet).
2. Tap **Take photo** and photograph the item.
3. The next number appears large on screen — put that sticker on the item.
4. Optionally type a name or notes, then take the next photo.
5. Tap an item in the list to view, edit, replace the photo, or delete it.

Deleted numbers are **not reused**. If you delete item 2, the next photo is still 3, 4, and so on.

Optional: add the page to your home screen (browser menu → Add to Home screen) so it opens like an app, including offline after the first visit.

## Menu

- **Download CSV list** — number, name, notes, and date (no photos).
- **Print / save as PDF** — a printable photo list. On the phone, choose Save as PDF in the print screen.
- **Download full backup** — a JSON file that includes the photos. Keep this somewhere safe.
- **Restore from backup** — replaces the list in this browser with a backup file.

## Where the data is stored

Everything stays **on this phone, in this browser**, using IndexedDB. There is no server copy.

- Chrome and Samsung Internet do not share the same list.
- A different phone or computer starts with an empty list.
- Clearing the site data, app data, or some browser “clean-up” tools will wipe the list.
- Photos are compressed to JPEG, longest side 1280px, before they are saved.

Use **Download full backup** regularly if the list matters. Storage space depends on the phone (often hundreds of photos are fine); the app will warn if space is running low.

## Local preview

```bash
cd /workspace/hattingh-golf-inventory
python3 -m http.server 8766
# open http://127.0.0.1:8766/
```
