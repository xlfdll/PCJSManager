# PCjs Manager

A machine manager for the [PCjs](https://www.pcjs.org) PC emulator, in the spirit of 86Box: pick a machine,
adjust its hardware, choose disk images, save your configurations, and start them in the browser.

It is a static site (plain HTML, CSS and ES modules; no build step, no dependencies). The PCjs emulator
files are **not** part of this repository: a sync script downloads just the ones it needs from PCjs's
official GitHub repository (or copies them from a local PCjs clone) into the gitignored `pcjs/` folder.

## Features

- **Machines**: the sidebar lists your saved machines (stored in the browser's localStorage). Setting changes
  (including the name and machine type) are saved only when you click *Apply* (*Discard* drops them;
  switching machines, starting the machine or leaving the page with unapplied changes asks first). *+ Add* opens a searchable list of the default machines (catalog presets, grouped
  by machine type) in a sortable list view or a tile view: *Add* saves an editable copy, *Try* runs a
  default without saving it.
- **Hardware settings**: BIOS, ROM BASIC, CPU and speed, math coprocessor, memory, video adapter,
  keyboard controls, serial mouse, floppy drives (count and type), hard disks (count and drive type),
  an ATAPI CD-ROM drive (AT-class machines), a Sound Blaster 1.5 / 2.0 / Pro (port,
  IRQ, DMA), serial/parallel ports, PC speaker, auto-start and keys typed at startup. DIP switches (PC, XT) and CMOS
  settings (AT, DeskPro) are derived from these settings.
- **Disk images** per drive:
  - floppies: the PCjs diskette library (about 1,500 disks, filtered to the formats the drive accepts;
    downloaded from diskettes.pcjs.org at startup),
  - hard disks: a blank (unformatted) disk or prepared PCjs images (downloaded from harddisks.pcjs.org),
  - your own images uploaded into the browser (IndexedDB; never sent to the server; up to 256 MB, so
    hard disk images saved from a machine can be uploaded again),
  - any URL (raw `.img` or PCjs `.json` image; other servers must allow CORS).
- **CD-ROM discs**: one of PCjs's CD-ROMs (read from pcjs.org piece by piece while the machine uses them),
  or your own CD-ROM image (`.iso`, up to 900 MB) uploaded into the browser. PCjs reads a CD-ROM as
  32 KB pieces (`<disc>/x00000`, `x00001`, ...) rather than as one file, so on the machine page
  `js/localdisc.js` replaces `XMLHttpRequest` with a version that answers requests under `local-disc/`
  by slicing those pieces out of the stored image; every other request goes out unchanged. (A service
  worker could do the same, but browsers only allow those on HTTPS sites and localhost.) DOS needs a
  CD-ROM driver and MSCDEX on its boot disk.
- **Machine packages** (`.pcjsmachine`, *More ▾ → Export machine package*): one file holding a complete
  custom machine to move to another browser or PC: its configuration plus every hard disk image,
  embedded whatever its source (this browser, the local mirror, pcjs.org or a URL). Floppies are not
  included (library and URL floppies stay references), nor is a CD-ROM image stored in the browser. *Import…* takes packages and configuration
  files; a package's hard disks are stored in the importing browser. The format is a plain ZIP:
  `machine.json` (`{format: "pcjsmanager-machine", version: 1, machine: {name, machine, settings}}`, with
  hard disk media `{type: "package", file}`) and `disks/C.img` / `disks/D.img`.
- **Import / export of configurations**: download one configuration or all of them as JSON, and import
  them again (imports never overwrite existing machines).
- **Download PCjs machine XML** for a configuration.
- **File dialogs** show named filters ("PCjs Manager Machine Packages (*.pcjsmachine)", "Disk Images (...)") in
  Chrome and Edge when the site is served over HTTPS or from localhost; elsewhere they fall back to a
  plain file input and a regular download.
- **Running**: each machine has a *Screen* tab beside its settings tabs. While it runs, the settings
  stay viewable but locked, and the header offers *Screenshot* (PNG of the display), *New tab*,
  *Restart* and *Stop*. One machine runs at a time per page; *New tab* (or `run.html#config=...`) runs
  more in parallel. A default being tried appears in the list until it is stopped or saved.
- **Debugger** (Options tab, per machine): PCjs's debugger console under the screen: a command line
  (`?` for help; e.g. `r` registers, `u` unassemble, `d` dump, `bp` breakpoints), output, live registers
  and flags matching the CPU (8088/8086, 80286 or 80386 panel), and Run / Step / Reset.
- **Status panel** beside the machine (above it on phones): the keyboard's Caps / Num / Scroll lights and
  an activity light per drive (Floppy 1/2, HDD 1/2, CD-ROM; green while reading, amber while writing). PCjs has
  no hard disk activity signal, so `js/status.js` hooks the read/write methods of PCjs's FDC and HDC
  classes. That needs PCjs's uncompiled build (`pcx86-uncompiled.js`, which also has the debugger), so
  every machine loads it: 3.6 MB instead of 0.5 MB, and measured just as fast (about 225 MHz either way
  for an XT at PCjs's top 305 MHz setting, on the development PC).
  Below it, a mouse panel shows whether the mouse is captured (Esc releases it).
- **Focus** (right end of the Screen tab's tab row): hides everything but the machine and its status
  panels; *Show panels* on the slim bar at the top brings them back.
- **Remembered floppies**: in a saved machine, a disk loaded with the drive controls under the screen
  (Load, or Mount for a file, which is then stored in this browser) becomes that drive's startup disk
  (Options tab: *Remember floppies loaded while running*, on by default).
- **Keeping hard disk changes**: the machine's own *Save C:* / *Save D:* button stores the disk in this
  browser and attaches it to the machine (replacing its previous save), so the next start continues
  from it; the notice also offers the image as a download.

- **Phones**: the layout adapts to small screens (tested at iPhone size); PCjs switches its on-screen
  keyboard to a phone layout by itself on phones.

Machines and presets:

| Machine | Family | Presets |
|---|---|---|
| IBM PC (5150) | `ibm5150` | MDA 64 KB, CGA 64 KB |
| IBM PC XT (5160) | `ibm5160` | CGA or EGA, 640 KB, 10 MB hard disk |
| IBM PC AT (5170) | `at` | EGA 1 MB with 20 MB hard disk; VGA 2 MB with Windows 3.1 |
| COMPAQ Portable | `ibm5150` | 128 KB |
| COMPAQ DeskPro 386 | `deskpro386` | VGA 4 MB with Windows/386; EGA 2 MB with a blank 47 MB hard disk |
| AT&T 6300 | `fixed` | CGA, 640 KB |
| Columbia Data Products MPC 1600 | `fixed` | CGA, 640 KB |
| Zenith Z-150 | `fixed` | CGA, 640 KB (press B at the monitor prompt to boot) |

The `fixed` family uses the DIP switch settings that PCjs ships for machines whose switch layouts differ
from IBM's, so their memory and drive count are fixed. Definitions for the COMPAQ LTE/286 and the
Progressive Pro 386 are in `defs/machines/` but not listed in the catalog (see `@disabled` in
`defs/catalog.json`): neither boots in PCjs 2.26 yet.

## Layout

```
index.html          manager UI
run.html            emulator host page (loads PCjs, builds the machine from the URL hash)
css/                styles
images/icon.svg     app icon (browser tab, app bar, About dialog)
images/apple-touch-icon.png, favicon.ico   the icon rendered from icon.svg (home screens, /favicon.ico)
js/
  app.js            manager UI logic
  catalog.js        loads defs/, maps PCjs paths into pcjs/
  settings.js       configuration defaults, validation, storage, import/export
  machinexml.js     builds PCjs machine XML; machine families (DIP switch logic) live here
  disks.js          PCjs diskette library + local images (IndexedDB)
  localdisc.js      serves stored CD-ROM images (.iso) to PCjs in 32 KB pieces (machine page)
  migrate.js        carries over data saved under the old XDPCJS name
  share.js          configuration <-> URL hash
  files.js          open/save dialogs with named file type filters
  package.js        .pcjsmachine machine packages (build / import)
  zip.js            minimal ZIP reader/writer (CompressionStream; no dependencies)
  localdisks.js     local disk mirrors (disks/index.json) -> path mapping, online/offline modes
  prefs.js          app-wide preferences (Settings popup), kept in localStorage
  run.js            run.html logic
  status.js         status panel beside the machine: keyboard and drive activity lights (machine page)
  pcjsfixes.js      fixes for PCjs mouse capture (refused pointer lock; a free mouse acts like a VM's)
css/theme.css       color tokens shared by both pages (light/dark)
defs/
  catalog.json      PCjs runtime paths, machine definition list, built-in presets
  machines/*.json   machine definitions
scripts/
  sync-pcjs.ps1 / sync-pcjs.sh   fetch the needed PCjs files into pcjs/ (GitHub or a local clone)
  deploy.ps1 / deploy.sh         mirror the site into the web server folder
web.config          IIS settings (.json5 MIME type, default document, revalidation)
pcjs-patches/       fixed copies of PCjs files, overlaid onto pcjs/ by the sync scripts
pcjs/               (gitignored) synced PCjs files
```

## Setup

Windows (PowerShell):

```powershell
.\scripts\sync-pcjs.ps1                      # latest PCjs from https://github.com/jeffpar/pcjs
.\scripts\deploy.ps1 -Target Z:\Sites\Web\pcjs
```

Linux (bash 4+, curl, rsync):

```bash
scripts/sync-pcjs.sh
scripts/deploy.sh /var/www/pcjs
```

The sync scripts download only the files the machine definitions reference (about 45 files, 9 MB), all
at one commit of the chosen branch or tag (`-Ref` / `--ref`, default `master`), into a staging folder
that replaces `pcjs/` only when everything succeeded; `pcjs/SYNCED-FROM.txt` records the commit. To use
a local clone instead: `-PcjsRepo D:\src\pcjs` / `--local ~/src/pcjs` (or `PCJS_REPO`).

The deploy scripts **mirror** the target folder: anything there that is not part of the site is deleted,
except the `disks` folder (see below).
The site works from any virtual directory (paths are resolved relative to `index.html`).

On IIS, `web.config` adds the `.json5` MIME type that PCjs ROM files need. On other servers, serve
`.json5` as `application/json`.

## Local disk image mirrors

`scripts/sync-disks.ps1` (Windows) and `scripts/sync-disks.sh` (Linux; bash 4+, git, curl) clone or
update the official PCjs disk image repositories on GitHub into `<site>/disks` (`diskettes`,
`gamedisks`, `miscdisks`, `pcsigdisks`) and download the prepared hard disk images listed in
`defs/machines` into `<site>/disks/harddisks`. The deploy scripts copy both scripts into
`<site>/disks`; run one there:

```
.\sync-disks.ps1        # Windows PowerShell
./sync-disks.sh         # Linux
```

Each run also writes `<site>/disks/index.json`, the inventory PCjs Manager reads: mirrored collections and
hard disk images then load from this server (the disk picker marks them *This server*, and the disk
list inside a running machine uses them too); everything else still loads from pcjs.org. *⚙ Settings* chooses how the mirror is used: **Automatic**
(default; mirror first, then pcjs.org), **Online** (always pcjs.org) or **Offline** (mirror only; other
disks are hidden and never downloaded). It also shows the mirror's status. A collection listed in
`index.json` is assumed complete.

Clones are shallow and reset to the latest source commit on each run. IIS (`web.config`) never serves
`.git` folders or the `.ps1`/`.sh` scripts.

## Adding a machine

1. Create `defs/machines/<id>.json`. Use `ibm-5150.json` as a template. Paths to PCjs files are written
   exactly as in the PCjs repository (`/machines/pcx86/...`), so they can be copied from PCjs's own
   `machine.xml` files. Choices can carry `roms` (added to the machine) and video/keyboard choices
   a `ref` to a PCjs component XML file (inlined into the machine).
2. Add it to `machines` in `defs/catalog.json`, and optionally add a preset under `presets`.
3. Pick a `family` (`ibm5150`, `ibm5160`, `at`, `deskpro386`, `fixed`); a machine whose switches, CMOS or
   memory map differ from these needs a new entry in `FAMILIES` in `js/machinexml.js`. A hard disk
   controller is described by `hdc` (type, drive types, prepared images, and an optional controller ROM).
4. Run the sync script again: it picks up every PCjs file the new definition references.

Options that the UI does not place on a specific tab appear on the *Machine* tab.

## Notes

- **Disk changes** made inside a running machine are lost when it stops; use the machine's Save
  buttons to download a disk image and upload it under Local images.
- **Fixing PCjs files**: put a corrected copy under `pcjs-patches/` at the same path as in PCjs; see
  `pcjs-patches/README.md`.
- PCjs uses XSLT to build the machine's controls. `xslt-polyfill.min.js` (from PCjs) covers browsers
  that have removed built-in XSLT support.
- `run.html` loads PCjs with static `<script>` tags because PCjs starts machines from the page `load`
  event; keep its paths in sync with `runtime` in `defs/catalog.json`.
