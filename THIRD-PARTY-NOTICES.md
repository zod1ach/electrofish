# Third-party notices

ElectroFISH is distributed as a desktop application that bundles
third-party open-source software. This file lists the components that ship in, or
are required to run, a build of the application, with the licence each one declares.

**Method.** Compiled by reading the installed package metadata in
`frontend/node_modules` (each package's own `package.json` and `LICENSE` file)
and in `backend/.venv` (Python distribution metadata). Versions are the ones
resolved by `frontend/package-lock.json` and `backend/requirements.txt`. Licence
names are as the packages declare them; the authoritative text is the `LICENSE`
file inside each package. Nothing here is legal advice — see `LICENSE.md` for
this project's own licence.

**How to regenerate.** Re-run `npm ls --depth 0` in `frontend/` and
`python -m pip list` in `backend/`, then re-read the metadata. This list covers
direct runtime dependencies; transitive packages carry their own notices inside
`node_modules` and the virtualenv and are covered by the summary at the end.

---

## Frontend — runtime dependencies (`frontend/package.json`)

These are compiled into the Vite bundle that ships inside the installer.

| Package | Version | Licence | Project |
|---|---|---|---|
| `@fontsource/ibm-plex-mono` | 5.3.0 | OFL-1.1 | https://fontsource.org/fonts/ibm-plex-mono |
| `@fontsource/ibm-plex-sans` | 5.3.0 | OFL-1.1 | https://fontsource.org/fonts/ibm-plex-sans |
| `@radix-ui/react-dropdown-menu` | 2.1.16 | MIT | https://radix-ui.com/primitives |
| `@radix-ui/react-select` | 2.2.6 | MIT | https://radix-ui.com/primitives |
| `boring-avatars` | 2.0.4 | MIT | https://boringavatars.com/ |
| `clsx` | 2.1.1 | MIT | https://github.com/lukeed/clsx |
| `d3` | 7.9.0 | ISC | https://d3js.org |
| `lucide-react` | 0.468.0 | ISC | https://lucide.dev |
| `maplibre-gl` | 5.21.0 | BSD-3-Clause | https://maplibre.org/ |
| `motion` | 12.38.0 | MIT | https://github.com/motiondivision/motion |
| `react` | 19.2.4 | MIT | https://react.dev/ |
| `react-dom` | 19.2.4 | MIT | https://react.dev/ |
| `tailwind-merge` | 2.6.1 | MIT | https://github.com/dcastil/tailwind-merge |
| `three` | 0.169.0 | MIT | https://threejs.org/ |

Build-time only (not shipped): `typescript`, `vite`, `@vitejs/plugin-react`,
`tailwindcss`, `postcss`, `autoprefixer`, `eslint` and its plugins, `vitest`, and
the `@types/*` packages. All are MIT except `typescript` (Apache-2.0).

### Bathymetry data

The seabed and land elevations come from the **ETOPO 2022 Global Relief Model**
(60 arc-second surface elevation) of the NOAA National Centers for Environmental
Information, converted into the app's tiled format by
`backend/tools/build_relief.py`. It is a work of the U.S. Government and in the
public domain. Cite it as: NOAA National Centers for Environmental Information.
2022: ETOPO 2022 15 Arc-Second Global Relief Model. NOAA National Centers for
Environmental Information. https://doi.org/10.25921/fd45-gt74

`h5py` (BSD-3-Clause) reads the source file during that conversion only; it is
not part of the app.

### Map data

`maplibre-gl` is the rendering library only. Map **tiles and styles** are fetched
at runtime from [MapTiler](https://www.maptiler.com/) using a key the end user
supplies themselves (see README.md). No MapTiler key and no map data are
bundled. MapTiler's terms, and the OpenStreetMap ODbL attribution its styles carry,
apply to the user's own key and are shown by the map's on-canvas attribution control.

---

## Backend — runtime dependencies (`backend/requirements.txt`)

These are frozen into the PyInstaller bundle that ships inside the installer.

| Package | Version | Licence | Project |
|---|---|---|---|
| `fastapi` | 0.115.0 | MIT | https://github.com/fastapi/fastapi |
| `uvicorn[standard]` | 0.30.0 | BSD-3-Clause | https://www.uvicorn.org/ |
| `numpy` | 1.26.4 | BSD-3-Clause | https://numpy.org |
| `scipy` | 1.13.1 | BSD-3-Clause | https://scipy.org/ |
| `pygeomag` | 1.1.0 | MIT | https://github.com/boxpet/pygeomag |
| `python-multipart` | 0.0.9 | Apache-2.0 | https://github.com/andrew-d/python-multipart |
| `pydantic` | 2.7.0 | MIT | https://github.com/pydantic/pydantic |

Pulled in transitively and also frozen into the bundle:

| Package | Version | Licence |
|---|---|---|
| `starlette` | 0.38.6 | BSD-3-Clause |
| `pydantic-core` | 2.18.1 | MIT |
| `annotated-types` | 0.8.0 | MIT |
| `typing-extensions` | 4.16.0 | PSF-2.0 |
| `anyio` | 4.15.1 | MIT |
| `idna` | 3.20 | BSD-3-Clause |
| `click` | 8.5.0 | BSD-3-Clause |
| `h11` | 0.16.0 | MIT |
| `httptools` | 0.8.0 | MIT |
| `python-dotenv` | 1.2.3 | BSD-3-Clause |
| `PyYAML` | 6.0.3 | MIT |
| `watchfiles` | 1.3.0 | MIT |
| `websockets` | 17.1 | BSD-3-Clause |
| `colorama` | 0.4.6 | BSD-3-Clause |

Development only (not shipped): `pytest` (MIT), `httpx` (BSD-3-Clause),
`ruff` (MIT), `pyinstaller` (GPL-2.0 **with the PyInstaller bootloader
exception**, which permits distributing the frozen application under the
application's own licence).

### Geomagnetic model data

`pygeomag` bundles the **World Magnetic Model WMM2025** coefficient files
(`.COF`), which are copied into the PyInstaller bundle. WMM is produced by NOAA
NCEI and the British Geological Survey and is in the public domain / free to use.
The model has a five-year life span (01/01/2025 – 31/12/2029); the application
reports the model and its life span in each run's provenance.

---

## Desktop shell

| Component | Version | Licence |
|---|---|---|
| `electron` | 33.4.11 | MIT |
| `electron-builder` | 25.1.8 | MIT (build tool, not shipped) |
| `electron-updater` | 6.3.9 | MIT |

electron-updater ships with its own dependencies: `builder-util-runtime`,
`debug`, `fs-extra`, `js-yaml`, `jsonfile`, `lazy-val`, `lodash.escaperegexp`,
`lodash.isequal`, `ms`, `tiny-typed-emitter` and `universalify` (MIT),
`graceful-fs` and `semver` (ISC), `argparse` (Python-2.0) and `sax`
(BlueOak-1.0.0).

Electron embeds Chromium (BSD-3-Clause and a large number of compatible
third-party licences) and Node.js (MIT). The complete set of notices for those
components ships with the application: electron-builder copies
`LICENSE.electron.txt` and `LICENSES.chromium.html` from the Electron
distribution into the installed program folder.

---

## Provenance of the physics

The calculation code in `backend/calculations/` and `backend/api/` is a direct
port of MATLAB functions written by the University of Southampton EPE research
group; the docstrings name the source file for each port. It is not third-party
code, and its licence is the project's own — see `LICENSE.md`.
