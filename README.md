# MA7FAZTY — web version

The same household wallet as the Android app, running in a browser. It is built
from the app's own web bundle and talks to the **same Firebase project**, so a
phone and a browser are two windows onto one dataset: add an entry here and it
appears on the phones, and the other way round.

Generated from `ma7-www/` by `build-web.js` — these files are not edited by hand.

---

## Using it

Open the address, then **Menu ▸ Firebase Sync**:

1. Paste your Firebase **Web app config** into *Firebase project* and save.
   That config is a set of public identifiers, not a service-account key.
2. Sign in with your wallet account under *Your account*.

Your months, pockets and VISA figures download, and from then on every change
syncs both ways.

The first screen asks for the names of the one or two people using the wallet.
Those are stored on the device and in Firebase, never in this repository.

### Put it on the Home Screen

- **Android / Chrome:** ⋮ → *Add to Home screen*
- **iPhone / Safari:** Share → *Add to Home Screen*

It then opens full screen with its own icon and keeps working with no signal.

---

## What it does

- **Monthly budget** split into a pocket per person plus a shared *Home* pocket.
- **Cash, INSTAPAY and VISA kept apart.** Cash and INSTAPAY come out of a
  pocket; VISA is a credit line with its own limit, installments and refunds.
- **INSTAPAY behaves like an ATM withdrawal:** the amount is added back to the
  budget and to the pocket, so it nets to zero.
- **Paid for others**, with collection back into the budget or the bank.
- **Export** to Excel, PDF, CSV or Google Sheets.
- **Import** an `.xlsx` or `.csv` file into the open month — see below.
- **Offline first.** Entries made with no signal are queued and sent on the next
  connection, the same way the phones do it.

---

## Importing a spreadsheet

**Menu ▸ Import from Excel / CSV.** Six columns, named on the first row:

| Date | Amount | Category | Pocket | Method | Note |
|---|---|---|---|---|---|
| 2026-12-01 | 250 | Grocery | *a person* | Cash | milk |
| 2026-12-04 | -300 | Shopping | *a person* | Visa | refund |

Arabic column names work too: `التاريخ` `المبلغ` `الصنف` `الجيب` `طريقة الدفع` `ملاحظات`.
Column order does not matter, and extra columns are ignored.

**The sign decides what a row means:**

| Amount | Method | Result |
|---|---|---|
| positive | any | an expense |
| negative | Visa | a refund or cashback — it frees that much of the VISA limit |
| negative | Cash / Insta | money in — added to the budget and to that pocket |

Everything lands in the **month open in the app**, whatever the dates say.

A category that is not already in your list is filed under **Home**, with the
name you wrote kept at the front of the note. An import never changes your
category list, so a typo in a file cannot become a category.

A row is skipped — and the rest still imported — when its amount is missing or
zero, its payment method is not recognised, or its pocket is not one of yours.
The screen names each skipped row and why, and nothing is saved until you press
the green button. The toast that follows offers **Undo**.

---

## Privacy

- **Nothing personal is in this repository.** The Firebase config, the account
  and every figure are typed into the browser and kept there; the public files
  are only the program. Opening the address shows an empty wallet.
- **The repository is public** because GitHub Pages is free only for public
  repositories. That exposes the code, never the data.
- Deleting data on one device carries to the others, the same merge rules the
  two phones already use between themselves: the later change wins, and a
  deletion beats an edit made at the same moment.

---

## Rebuilding

Change `ma7-www/` or `patches/`, then:

```
node build-web.js
```

and upload the changed files from `site/` (**Add file ▸ Upload files** —
uploading over the top replaces them). Browsers pick up the new version on their
next load; the service worker fetches code from the network first, so a stale
copy is only used when there is no signal.

`patches/import-sheet.js` and `patches/screen-import.frag.js` are shared
byte-for-byte with the Android build, so the browser and the phones cannot drift
apart.
