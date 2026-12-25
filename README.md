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

## Saying an expense

Open **+ (Add Expense)** and press **Say it**, then speak one sentence. The
screen fills the form and stops there — nothing is saved until you press Save,
so a misheard word costs a glance, not a record.

Sentences it reads, in Arabic or English:

| Said | Understood |
|---|---|
| `grocery 150 cash` | Grocery · 150 · Cash |
| `بقالة بمية وخمسين كاش` | Grocery · 150 · Cash |
| `هدوم بـ ٦٠٠ فيزا ل...` | Shopping · 600 · Visa · that person's pocket |
| `مواصلات بعشرين امبارح` | Transport · 20 · yesterday |

- **Amounts** in digits or in words, Arabic or English, including Arabic-Indic
  digits and compounds such as "الف وتلتمية وخمسة وعشرين".
- **Categories** are matched against your own list, whatever language they are
  written in, plus everyday words that lead to one of them.
- **Methods** Visa, Cash, INSTAPAY. **Pockets** by name, even when the name is
  stored in Latin letters and spoken in Arabic. **Dates** today, yesterday,
  the day before, or a day number.
- **It never adds a category.** A word that is not in your list leaves the
  category empty and says so, the same rule the spreadsheet import follows.
- Anything it could not read it reports as still needed, and clears that field
  rather than leaving an older value under the warning.

Each sentence describes one whole expense, so the amount, note and date start
fresh every time you speak.

The button is hidden on a device with no speech recognition, and in browsers
that do not support it.

---

## Privacy

- **Nothing personal is in this repository.** The Firebase config, the account
  and every figure are typed into the browser and kept there; the public files
  are only the program. Opening the address shows an empty wallet.
- **The repository is public** because GitHub Pages is free only for public
  repositories. That exposes the code, never the data.
- **Speaking an expense** sends the audio to the browser's own speech service
  to be turned into text, the way dictation works everywhere else on the
  device. Only the words come back. Reading those words into amount, category,
  method, pocket and date happens here, on the device, with no key and no
  request of its own — so the figures themselves are never sent anywhere.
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
