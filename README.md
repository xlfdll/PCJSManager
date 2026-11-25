# XDPCJS

A machine manager for the [PCjs](https://www.pcjs.org) PC emulator, in the spirit of 86Box: pick a machine,
adjust its hardware, choose disk images, save your configurations, and start them in the browser.

It is a static site (plain HTML, CSS and ES modules; no build step, no dependencies). The PCjs emulator
files are **not** part of this repository: they are copied from a PCjs clone into the gitignored `pcjs/`
folder by a sync script.

## Features

- **Machines**: the sidebar lists your saved machines (stored in the browser's localStorage); changes are
  saved automatically. *+ Add* opens a searchable list of the default machines (catalog presets, grouped
  by machine type): *Add* saves an editable copy, *Try* runs a default without saving it.
- **Hardware settings**: BIOS, ROM BASIC, CPU speed, 8087 coprocessor, memory, video adapter, keyboard
  controls, serial mouse, floppy drives (count and type), serial/parallel ports, sound, auto-start and
  keys typed at startup. DIP switches are derived from these settings.
- **Disk images** per drive:
  - the PCjs diskette library (about 1,500 disks; downloaded from diskettes.pcjs.org at startup),
  - local floppy images uploaded into the browser (IndexedDB; never sent to the server),
  - any URL (raw `.img` or PCjs `.json` image; other servers must allow CORS).
- **Import / export**: download one configuration or all of them as JSON, and import them again
  (imports never overwrite existing machines).
- **Download PCjs machine XML** for a configuration.
- Machines run in an embedded view (*Stop*, *Restart*, *New tab*) or in their own tab via
  `run.html#config=...`.

Currently defined: **IBM PC (5150)** with MDA, 64 KB (the default) and its BIOS/memory/drive variants.

## Layout

```
index.html          manager UI
run.html            emulator host page (loads PCjs, builds the machine from the URL hash)
css/                styles
js/
  app.js            manager UI logic
  catalog.js        loads defs/, maps PCjs paths into pcjs/
  settings.js       configuration defaults, validation, storage, import/export
  machinexml.js     builds PCjs machine XML; machine families (DIP switch logic) live here
  disks.js          PCjs diskette library + local images (IndexedDB)
  share.js          configuration <-> URL hash
  run.js            run.html logic
defs/
  catalog.json      PCjs runtime paths, machine definition list, built-in presets
  machines/*.json   machine definitions
scripts/
  sync-pcjs.ps1 / sync-pcjs.sh   copy the needed PCjs files into pcjs/
  deploy.ps1 / deploy.sh         mirror the site into the web server folder
web.config          IIS settings (.json5 MIME type, default document)
pcjs/               (gitignored) synced PCjs files
```

## Setup

Windows (PowerShell):

```powershell
.\scripts\sync-pcjs.ps1 -PcjsRepo Z:\Repositories\pcjs
.\scripts\deploy.ps1 -Target Z:\Sites\Web\pcjs
```

Linux (bash 4+, rsync):

```bash
scripts/sync-pcjs.sh ~/src/pcjs
scripts/deploy.sh /var/www/pcjs
```

The deploy scripts **mirror** the target folder: anything there that is not part of the site is deleted.
The site works from any virtual directory (paths are resolved relative to `index.html`).

On IIS, `web.config` adds the `.json5` MIME type that PCjs ROM files need. On other servers, serve
`.json5` as `application/json`.

## Adding a machine

1. Create `defs/machines/<id>.json`. Use `ibm-5150.json` as a template. Paths to PCjs files are written
   exactly as in the PCjs repository (`/machines/pcx86/...`), so they can be copied from PCjs's own
   `machine.xml` files. Choices can carry `roms` (added to the machine) and video/keyboard choices
   a `ref` to a PCjs component XML file (inlined into the machine).
2. Add it to `machines` in `defs/catalog.json`, and optionally add a preset under `presets`.
3. If the machine needs a new `family` (DIP switch or chipset logic that differs from the IBM 5150),
   add a function to `FAMILIES` in `js/machinexml.js`.
4. Run the sync script again: it picks up every PCjs file the new definition references.

Options that the UI does not place on a specific tab appear on the *Machine* tab.

## Notes

- **Hard disks and CD-ROMs** are not configurable yet. The IBM 5150 has no hard disk controller.
  PCjs reads CD-ROMs as pre-split chunk files from a server folder rather than from a single `.iso`
  file, so a local ISO would need a conversion step (or a service worker that serves the chunks from
  the file).
- PCjs uses XSLT to build the machine's controls. `xslt-polyfill.min.js` (from PCjs) covers browsers
  that have removed built-in XSLT support.
- `run.html` loads PCjs with static `<script>` tags because PCjs starts machines from the page `load`
  event; keep its paths in sync with `runtime` in `defs/catalog.json`.
