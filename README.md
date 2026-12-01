# ElectroFISH

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.24720282.svg)](https://doi.org/10.5281/zenodo.24720282)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-blue.svg)](LICENSE.md)
[![Release](https://img.shields.io/github/v/release/zod1ach/electrofish?label=release)](https://github.com/zod1ach/electrofish/releases/latest)
[![Tests](https://github.com/zod1ach/electrofish/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zod1ach/electrofish/actions/workflows/ci.yml)
[![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS-lightgrey.svg)](https://github.com/zod1ach/electrofish/releases/latest)
[![Download](https://img.shields.io/badge/download-installers-brightgreen.svg)](https://github.com/zod1ach/electrofish/releases/latest)

ElectroFISH (ELECTROmagnetic Field Investigation of Submarine High voltage
cables) computes the magnetic and electric fields around subsea power cables.
Up to version 2.7 it was called EM Calculator. It was developed in the Electrical Power Engineering
group at the University of Southampton and is based on the group's MATLAB models.

It is a desktop application for Windows and macOS: a React interface and a Python
(FastAPI) calculation engine, packaged together with Electron. Everything is
calculated locally. The only network access is the optional MapTiler basemap.

![The magnetic field map of a three-core HVAC cable in ElectroFISH](frontend/public/manual/img/hvac-plots.png)

New to the app? The user manual
([`frontend/public/manual/index.html`](frontend/public/manual/index.html)) walks
through every screen with marked-up screenshots. In the app it is under
Help, User manual (or F1 in the desktop window). Hover help, a guided tour and a
"I want to…" task guide are built in as well.

## What it calculates

- **Three-core HVAC cables**, with or without magnetic armour: B and E field
  maps over the cross-section; the field against distance from the cable,
  around it and along one lay length; and along the seabed for a buried cable.
  Sheath and armour reduction factors are included.
- **DC cables** (bipole, monopole, or monopole with a return cable): the cable's
  own field and how it changes the Earth's field in magnitude and direction,
  with the angle between the cable and the geomagnetic field.
- **The geomagnetic field** from the World Magnetic Model (WMM2025), on a
  latitude/longitude grid or along a route.
- **A DC cable along a route**, with the Earth's field looked up at each point
  and the seabed depth taken from a built-in world bathymetry: how much the
  field's direction and strength change at the seabed and at the sea surface
  (the compass deviation a vessel would see) over the whole route. A route
  explorer shows the cross-section at any point, a map, a 3D view of the
  route over the seabed and a true-scale close-up of the chosen point, and
  compares any two points with the difference between them. Stretches of the
  route can be buried at their own depth, laid on the seabed or covered by
  rock; a sensor level (a magnetometer or an AUV) can be added at a height
  above the seabed; the route is summarised stretch by stretch with the
  disturbed length and area; and a heading rose shows how the effect at any
  point would change with the cable's bearing.
- **A DC cable over an area**: the cable placed at every point of a grid, for
  its own heading or the worst one, giving maps of the disturbed seabed width,
  the compass deviation at the sea surface and the cable's field, to site a
  route before it is drawn.
- **Exposure figures** for every cross-section: how far each field level
  reaches in any direction (over a whole lay length for an AC cable), the
  width of seabed above each level, and the field straight up from the seabed
  to the sea surface. For a DC cable, also the scalar anomaly ΔF that a
  total-field magnetometer records, and the effect against the cable's heading.
- **Bathymetry** for any area, from NOAA's ETOPO 2022 global relief model.
- **Parameter sweeps** over cable parameters, or over location and date, and
  one-at-a-time sensitivity studies with a tornado chart and elasticities.

The physics behind each analysis, its assumptions and its open questions are
described in [docs/models.md](docs/models.md).

Cross-section maps are computed on a polar mesh that is finest at the cable
surface (a quarter of a millimetre between rings by default) and coarser further
out. The plots are interactive: zoom and pan, probes, and PNG/CSV export.
Slices, thresholds and comparisons between runs are set up in one dialog that
shows the result as it is set up, and are kept with the run as derived views.
Values along a line drawn on a map are exported straight from the model rather
than interpolated from the plot.

Any plot can also be made into a figure for a report or a paper: set its size
in millimetres or inches and its resolution, its text, fonts, axis limits,
scales, colours and line styles, on a white page or the app's dark one, with a
live preview of the result. For a stored run the plot can be computed again for
the figure alone with changed cable parameters or run options (a wider map
window, another current); the file and the run are not changed. The PNG
records its resolution, so it opens at its intended size.

Each run can be written up as a report (HTML, or printed to PDF) with its
inputs, options, results, every plot as a figure, a methods paragraph, the
model's assumptions and references, its provenance and how to cite the
software. The model can be evaluated exactly at a list of points, and route
samples and summaries exported as CSV. Routes can be imported from a CSV of
latitudes and longitudes. Projects can be exported and imported as one file,
and an example project is available from the projects page. Every parameter
has a short explanation, the forms draw the cable to scale as it is edited,
a glossary explains the terms used, field values can be shown in µT, mG, G, nT
or A/m, and deletions can be undone for a few seconds.

## Repository layout

```
backend/    FastAPI app: field calculations (calculations/), API and run engine (api/), tests
frontend/   React + TypeScript interface (Vite, Tailwind, d3, MapLibre)
electron/   Desktop shell: starts the bundled backend and opens the app window
tools/      Scripts that take the user manual's screenshots
docs/       Model documentation
```

## Development setup

You need Python 3.12 (the pinned NumPy and SciPy versions do not support newer
releases) and Node.js 24.

Backend:

```bash
cd backend
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt
.venv/Scripts/python -m uvicorn main:app --reload --port 8000
```

On macOS or Linux use `.venv/bin/python` instead of `.venv/Scripts/python`.

Frontend, in a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Then open http://localhost:5173. The Vite dev server forwards `/api` requests to
port 8000; set `DEV_API_TARGET` in `frontend/.env.local` to use a backend on
another port.

### Bathymetry

Seabed depths come from NOAA's ETOPO 2022 global relief model (60 arc seconds,
public domain), converted into a tiled file the app reads on demand. The file is
not in the repository; build it once:

1. Download `ETOPO_2022_v1_60s_N90W180_surface.nc` (about 480 MB) from
   https://www.ncei.noaa.gov/products/etopo-global-relief-model.
2. Convert it (a few minutes; the result is about 190 MB):

   ```bash
   cd backend
   .venv/Scripts/python -m pip install -r requirements-data.txt
   .venv/Scripts/python tools/build_relief.py path/to/ETOPO_2022_v1_60s_N90W180_surface.nc
   ```

The file lands in `backend/data/relief/`, where the backend and the installer
build look for it (or set `EM_RELIEF_FILE` to its path). Without it the app
still runs; route profiles then have no depth or sea-surface results.

### Maps

The map views use a free MapTiler key. Each user adds their own through the
**Map key** dialog in the app; it is stored in the browser and never shipped
with the build. For development you can instead set `VITE_MAPTILER_KEY` in
`frontend/.env` (copy `frontend/.env.example`).

## Tests

```bash
cd backend
.venv/Scripts/python -m ruff check .
.venv/Scripts/python -m pytest
```

```bash
cd frontend
npx tsc -b
npm run lint
npm test
```

The backend tests include golden results for the cable models and a parity
check against `backend/tests/matlab_updated_ref.py`, an independent
transcription of the group's MATLAB code. GitHub Actions runs all of the above
on every push.

## User manual

The manual is a static page, `frontend/public/manual/index.html`, with its
pictures in `frontend/public/manual/img/`. It is served at `/manual/` by the
dev server and by the packaged app. The pictures are taken from the running app
by `tools/manual/`: build the frontend, then

```bash
backend/.venv/Scripts/python tools/manual/serve.py --fresh
node tools/manual/setup-data.mjs
npx electron tools/manual/capture.cjs
```

`serve.py` runs the backend on port 8003 with a throwaway data folder, the
second command makes the example project and its runs, and the third drives the
app and writes each picture with its numbered markers (`SHOTS=name,name` takes
only some). The pictures and their markers are listed in `tools/manual/shots.cjs`.

## Getting the Windows installer

There are two ways, and they give the same installer.

**Download it.** Each version's installer, `ElectroFISH-Setup-<version>.exe`,
is attached to its release on the
[Releases](https://github.com/zod1ach/electrofish/releases) page. Run it; it
installs for the current user, so administrator rights are not needed. The
installer is not code-signed yet, so Windows SmartScreen may ask you to confirm
(More info, Run anyway). The release notes give its SHA-256 checksum.

**Or install with one line.** Each command finds the latest release, downloads
the installer, checks it against the published SHA-256 and installs it. On
Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/zod1ach/electrofish/main/install.ps1 | iex
```

On a Mac, in Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/zod1ach/electrofish/main/install.sh | sh
```

**Build it with GitHub Actions.** The
[Windows installer](.github/workflows/windows-installer.yml) workflow builds it
from the repository on a clean Windows machine: Actions, Windows installer, Run
workflow (on your own fork, if you are not a maintainer). It downloads NOAA's
ETOPO 2022 grid, checks it against a pinned SHA-256 and builds the bathymetry
file from it (about 20 minutes the first time, then cached), builds the
frontend, the backend bundle and the installer, checks that the app, the
manual and the bathymetry are inside, and keeps the installer and its
checksum as a workflow artifact for 30 days. Pushing a version tag
(`v<version>`, matching `package.json`) does the same and attaches the
installer to a draft release of that tag.

## Getting the macOS app

The app is also built for macOS as a disk image, one for Macs with Apple
silicon (`ElectroFISH-<version>-mac-arm64.dmg`) and one for Macs with an
Intel processor (`ElectroFISH-<version>-mac-x64.dmg`). Both are on the
release page beside the Windows installer.

1. Open the disk image and drag ElectroFISH into Applications.
2. Open it. The app is not signed with an Apple developer certificate, so
   macOS stops it the first time: open System Settings, Privacy & Security,
   scroll to the message about ElectroFISH, press Open Anyway and confirm.
3. If macOS says the app is damaged, run this once in Terminal and open the
   app again:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/ElectroFISH.app"
   ```

The [macOS installer](.github/workflows/macos-installer.yml) workflow builds
both disk images the same way the Windows workflow builds the installer, on a
version tag or from Actions, Run workflow. It gives the app an ad-hoc
signature, starts the packaged app and keeps a screenshot of it with the disk
image. On a tag the disk images are added to the same draft release.

To build one locally on a Mac, install PyInstaller into the backend
environment, then run `npm install`, `npm run build:frontend`,
`cd backend && .venv/bin/python -m PyInstaller em_calculator.spec --clean --noconfirm`
and `npx electron-builder --mac dmg`.

On macOS the app keeps its data in `~/Library/Application Support/EMCalculator`
and does not update itself: each new version is a new download.

### Updates

From version 2.7.0 the app installed on Windows can update itself; earlier
versions, and the macOS app, are updated by installing the new version by hand.

- **Where it looks.** The app checks this repository's
  [published releases](https://github.com/zod1ach/electrofish/releases)
  about 15 seconds after it starts and once a day while it runs (Help, Check
  for updates does it at once). No token is built into the app, and no project
  data are sent.
- **It asks first.** A newer version appears as a card with its release notes:
  Update now, Later or Skip this version. Nothing is downloaded until the user
  presses Update now, and nothing is installed until they press Restart and
  install.
- **Backup before installing.** Before it installs, the app saves a consistent
  copy of the projects database to
  `%LOCALAPPDATA%\EMCalculator\backups\before-update-<version>-<time>.db`
  (the newest three are kept). If that fails the user is asked whether to go on.
- **Unsigned installer.** The installer is not code-signed, so Windows may ask
  the user to confirm the installation.

How a release reaches users:

1. Add a section for the version to [CHANGELOG.md](CHANGELOG.md) (it becomes
   the release notes; `node tools/release-notes.mjs <version>` prints it) and
   set the version in `package.json`.
2. Push the tag `v<version>`. The Windows installer workflow builds the
   installer, `latest.yml` and the `.blockmap`, and the macOS installer
   workflow builds the two disk images.
3. The Windows workflow creates a **draft** release `v<version>` with those
   files and the release notes, and the macOS workflow adds the disk images
   to it.
4. Review the draft on GitHub and press Publish. Installed apps see only
   published releases, so nothing reaches users before this step.

## Building the Windows installer locally

Install PyInstaller into the backend environment first
(`.venv/Scripts/python -m pip install pyinstaller`), then from the repository root:

```bash
npm install
npm run build:all
```

This builds the frontend, bundles the backend with PyInstaller (the frontend and
the bathymetry file, if built, are copied into the bundle) and produces
`dist-electron/ElectroFISH-Setup-<version>.exe`.
The version comes from the root `package.json`.

Build from a folder that is not synced by OneDrive or a similar client: sync
clients have been known to remove files from `frontend/dist` during the build.
Afterwards, check that `backend/dist/em-calculator-backend/_internal/frontend_dist/assets`
contains the `.js` files.

The installed app keeps its data (the projects database and `backend.log`) in
`%LOCALAPPDATA%\EMCalculator`. **File > Back up data** writes a copy of the
database. Starting the app with `--secure-api` makes the backend require a
per-launch token, for shared machines.

## Licence

ElectroFISH is released under the MIT licence; see [LICENSE.md](LICENSE.md).
Dependencies and their licences are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Citing

To cite the software, use the details in [CITATION.cff](CITATION.cff) (on
GitHub: Cite this repository). Each version is archived on Zenodo:
[doi.org/10.5281/zenodo.24720282](https://doi.org/10.5281/zenodo.24720282)
always points to the newest one, and version 2.8.0 is
[doi.org/10.5281/zenodo.24720283](https://doi.org/10.5281/zenodo.24720283).
