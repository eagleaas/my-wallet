# My Wallet — web version

The same wallet as the Android app, in a browser. It talks to the **same JSONBin
bin**, so the phones and the browser always show one dataset: add an entry here
and it appears on both phones, and the other way round.

Generated from `www/` by `build-web.js` — don't edit these files by hand.

---

## Putting it online (about 15 minutes, one time)

### 1. Make a free GitHub account

Go to <https://github.com/signup>. A username, an email and a password; that's all.
Your username becomes part of the address, so pick one you're happy to type.

### 2. Make a repository

Click **+** (top right) → **New repository**.

- **Repository name:** `my-wallet`
- **Public** — this has to be Public. GitHub only gives free accounts a website
  for public repositories. It's only the *program* that becomes public, never
  your money: your figures live in JSONBin behind your Master Key, and that key
  isn't in any of these files.
- Leave every tick box empty.

Click **Create repository**.

### 3. Upload the files

On the new empty page click **uploading an existing file**.

Open the `site` folder on your computer, select **everything inside it**
(Ctrl+A) and drag it onto the page. Wait for every file to finish, then click
**Commit changes**.

> One file, `.nojekyll`, is hidden by Windows. In File Explorer click **View**
> → **Show** → tick **Hidden items**, then select everything again.
>
> If it still doesn't upload, make it on GitHub instead: **Add file ▸ Create new
> file**, type `.nojekyll` as the name (with the dot, no extension), leave the
> box empty, **Commit changes**.

### 4. Switch the website on

**Settings** (top of the repository) → **Pages** (left side).

Under **Build and deployment**:

- **Source:** Deploy from a branch
- **Branch:** `main` and `/ (root)`
- **Save**

The first build takes a few minutes. Refresh that page until it shows your
address — until then the address gives a **File not found** page, which is
normal and does not mean you did anything wrong:

```
https://YOUR-USERNAME.github.io/my-wallet/
```

### 5. Connect it to your phones' data

Open that address, then **Menu ▸ Sync**. Type the **same Master Key and the same
Bin ID** you already use in the Android app (Menu ▸ Sync on the phone shows
them). Tap **Save & connect**.

Everything from the phones appears straight away.

### 6. Put it on the Home Screen (optional)

- **Android / Chrome:** ⋮ → *Add to Home screen*
- **iPhone / Safari:** Share → *Add to Home Screen*

It then opens full screen with its own icon, and keeps working with no signal.

---

## Changing it later

Edit the app in `www/` as usual, then run:

```
node build-web.js
```

and upload the contents of `site` again (**Add file ▸ Upload files** in the
repository — uploading over the top replaces them). Phones pick up the new
version the next time they're opened with a signal.

## Good to know

- **Your Master Key stays on your device.** You type it into each phone or
  browser once and it's kept there. It's never in these files and never reaches
  GitHub, so making the repository public doesn't expose your money.
- **It works offline.** Entries you add with no signal are kept and sent up the
  next time you're online, exactly like the app.
- **Anyone with the address sees an empty wallet,** not yours. Without your
  Master Key and Bin ID there's nothing to show.
- **The browser and the phones are equals.** Whichever device changes something
  last wins, and deletions carry across — the same merge rules the two phones
  already use between themselves.
- **If two devices save at the very same moment,** the later one wins and the
  other device re-sends its change on its next check, within a minute. Nothing
  is lost; it can just take one extra round to appear everywhere.
