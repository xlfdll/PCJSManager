# PCjs patches

Fixed copies of PCjs files. This folder mirrors PCjs's own paths, and the sync scripts
(`scripts/sync-pcjs.ps1` / `.sh`) copy every file here over the synced `pcjs/` folder, so a fix
survives re-syncing from a newer PCjs clone. Delete a file here once PCjs fixes it upstream.

| File | Fix |
|---|---|
| `machines/pcx86/ibm/hdc/10mb/pcdos200-win101-cga-xt3.xml` | Hard disk image moved from `/harddisks/pcx86/sys/dos/ibm/2.00/` to `/harddisks/pcx86/10mb/` (the old path returns 404). |
| `machines/pcx86/ibm/hdc/10mb/pcdos200-win101-ega-xt3.xml` | Same as above. |
| `machines/pcx86/ibm/hdc/20mb/pcdos320-win300-ega-at2.xml` | Image moved from `/harddisks/pcx86/sys/dos/ibm/3.20/` to `/harddisks/pcx86/20mb/`. |
| `machines/pcx86/ibm/hdc/20mb/compaq310-win386201-vga-at2.xml` | Image moved from `/harddisks/pcx86/sys/dos/compaq/3.10/` to `/harddisks/pcx86/20mb/`. |

PCjs Manager's own machine definitions (`defs/`) already use the corrected image paths; these patched
files matter only if a definition references these PCjs components, or if you use the synced
files with PCjs's own machine XML.
