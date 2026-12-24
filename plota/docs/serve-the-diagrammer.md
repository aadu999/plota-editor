# Serving `diagrammer.html` so the folder workspace works

The single-file build (`dist-single-clean/diagrammer.html`) is meant to be
double-clicked. In Chromium and Edge that is enough: measured on Chromium 1194,
a `file://` page is a secure context and both `showDirectoryPicker` and
`showSaveFilePicker` open their native dialogs there, so **Choose folder…** and
**Save to file…** both work straight off the disk.

Two cases still need an `http://localhost` origin:

* **Firefox and Safari** implement neither picker. Serving the page does not
  help there; use **Download .json**, or open the file in Chromium/Edge.
* A **Chromium build that refuses the picker** from `file://` (enterprise policy,
  or a future version tightening the rule). The Workspace panel detects this the
  first time a picker is refused and shows the recipe below.

## The recipe

Put `diagrammer.html` in a folder, open a terminal there, and run one of:

```sh
python3 -m http.server 8080          # Python 3, installed on macOS and most Linux
py -m http.server 8080               # Windows, Python from python.org
npx --yes serve -l 8080 .            # Node
php -S localhost:8080                # PHP
```

Then open:

```
http://localhost:8080/diagrammer.html
```

`http://localhost` is a secure context by definition, so the panel switches to
**Folder** mode and **Choose folder…** appears.

Stop the server with Ctrl-C when you are done. Nothing is uploaded anywhere —
the server only reads files off your own disk, and the diagrammer itself makes
no network calls for saving.

## What each destination means

| Destination | Needs | Where the file ends up |
| --- | --- | --- |
| **Save to file…** | `showSaveFilePicker` (Chromium, incl. `file://`) | the exact path you name; every later **Save** overwrites it silently |
| **Choose folder…** | `showDirectoryPicker` (Chromium, incl. `file://`) | one `.json` per diagram in that folder, listed in the panel |
| **Save all pages to a folder…** | either picker | one `.json` per page, named `<document> — <page>.json` |
| **Download .json** | nothing | your browser's downloads folder |
| **Save to browser** | `localStorage` | this browser only — easy to lose, so it is never the only offer |

Every one of these writes the editor's own `.json` format, so a file written by
one destination reopens unchanged through any of the others.
