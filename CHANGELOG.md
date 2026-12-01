# Changelog

All notable changes to ElectroFISH (EM Calculator up to version 2.7) are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the version
numbers follow [Semantic Versioning](https://semver.org/).

Each version's section is also its release notes: `node tools/release-notes.mjs <version>`
prints it, and the installer workflow uses it for the release, where the app's
"What's new" reads it.

## [2.8.1] - 2026-12-01

### Changed

- **Cite this software** (File info tab of a run) names the authors and gives
  the DOI of the archived software, in the text and in the BibTeX entry. A row
  of tags shows the version, the licence, the DOI and the source code; the
  last two open in the browser. A run report's "How to cite" follows.
- **ElectroFISH is open source**, released under the MIT licence. The source
  code and the installers are together at
  [github.com/zod1ach/electrofish](https://github.com/zod1ach/electrofish),
  and each version is archived on Zenodo
  ([doi.org/10.5281/zenodo.24720282](https://doi.org/10.5281/zenodo.24720282)).
- The app looks for its updates in that repository from this version on.
  Nothing changes in how an update is offered or installed.

## [2.8.0] - 2026-11-26

### Changed

- **The app is now called ElectroFISH**: ELECTROmagnetic Field Investigation
  of Submarine High voltage cables. Only the name changes. Your projects,
  preferences and map key stay where they are, and the update installs over EM
  Calculator. The Start menu and desktop shortcuts are named ElectroFISH, and
  the installer and disk image files start with ElectroFISH.
- A new DC cable starts with the CIGRE case 7 values: a cable radius of
  0.0617 m and a current of 2046 A. The example project's DC cables use them
  too. Existing DC cable files are not changed.

### Added

- **More colour maps on every map.** The colour scale panel of any map, and of
  the route map, offers Rainbow (Turbo) and the two-sided Red–yellow–blue,
  beside the two-sided Red–blue. They were in the figure editor only.
- **Level lines in figures.** A figure of a line plot draws the plot's level
  lines (such as 1 µT and 10 µT) dashed and labelled, as on screen. Under Line,
  Level lines switches them off, and Levels takes your own values.

### Fixed

- In a figure of a line plot the grid is drawn behind the curve, not over it.

## [2.7.2] - 2026-11-25

### Added

- **Millitesla.** Preferences offer mT for the magnetic flux density, beside
  µT, mG, G, nT and A/m.
- **A colour scale you can change on the route map.** Press the colour scale
  under the map of a route to choose its colours and to type the values at its
  two ends. Values beyond an end take that end's colour. The colours you choose
  are remembered.
- **The app for macOS.** A disk image for Macs with Apple silicon and one for
  Macs with an Intel processor. The manual's first chapter has the steps.

### Changed

- The slope of a cable along a route is called its Cable inclination
  everywhere, as on the cable file: in the plot along the route, on the route
  map, at the chosen point and in the comparison of two points.

## [2.7.1] - 2026-11-24

### Added

- **Starting cables for HVAC.** A cable file can start from a published cable:
  CIGRE case 8, a 220 kV export cable, or CIGRE case 2, a 30 kV array cable
  with magnetic armour. Choosing one fills every value.
- **A DC cable without the Earth's field.** A switch on the DC cable file,
  Include background geomagnetic field. Off, the file needs no location or
  Earth field, and a cross-section gives the cable's own field. New DC files
  start with it off in a Basic project and on in an Advanced one. Existing
  files keep it on.

### Changed

- The helix radius of an HVAC cable is no longer typed. It is computed from the
  conductor spacing, s / √3, and shown on the cable drawing.
- A new HVAC cable starts with the CIGRE case 8 values: a conductor spacing of
  0.1046 m and a current of 1135 A. Cable files still holding the earlier
  default spacing of 0.0892 m are corrected to 0.1046 m, which leaves their
  field as it was and corrects their sheath reduction factor.
- The example project's cables are the CIGRE case 8 export cable and the CIGRE
  case 2 armoured array cable.
- Clearer names: Conductor lay length, Armour lay length, Armour electrical
  conductivity, and Magnetic armour for the armour switch. A cable with
  non-magnetic armour is modelled with the switch off.
- The direction of a DC cable is its Cable azimuth (α) and Cable inclination
  (β). In a route profile they come from the route and the seabed.
- The equivalent armour thickness is no longer shown on the cable file.

### Fixed

- A colour bar split at a middle value, such as sea level on a map of
  elevation, now has ticks on both halves, on screen and in figures.

## [2.7.0] - 2026-11-19

### Added

- **Basic and Advanced modes.** A switch in each project's top bar. Basic shows
  the essentials: the model files, a run with a few options, and the standard
  plots and numbers. Advanced shows everything. New projects open in Basic,
  existing projects stay in Advanced, and switching never changes a file or a
  run.
- **A unit beside each value.** Type a length in m, cm or mm, a current in A or
  kA, and so on. The number converts when the unit is changed, and the unit is
  remembered with the file.
- **Your own contour levels.** In a map's Colours panel, choose Custom and type
  the levels, or a range as start:step:stop. Levels can be labelled on their
  lines, are remembered for each plot and carry into figures.
- **Clearer cable drawings.** The drawing on a cable file labels the air, the
  sea surface, the water, the seabed, the sediment and the cable. A cable file
  can hold a water depth, which runs use as their default.
- **Map figures.** A map of a cable's location, a route or an area as a figure
  for a report or a paper, on the built-in seabed map or an online basemap,
  with a scale bar, a north arrow and degree labels.
- **I want to…** The help guide is now a searchable list of tasks, each with
  its full steps, in the app (Ctrl and /) and at the front of the manual.
- **Built-in updates.** The desktop app says when a new version is available,
  shows its release notes, downloads it when asked, and makes a backup copy of
  the projects before installing. Help has Check for updates and What's new.
- A slot under each parameter for its typical range.

### Changed

- **Field against distance from an AC cable.** The main curve is now the
  largest value over one lay length, which is the same on both sides of the
  cable, for |B| and for |E|. The curve at a single plane, whose two sides
  differ because the cores are not mirror-symmetric, is shown in Advanced as
  detail.
- A run with a water depth draws the sea surface on its maps when it lies
  inside the plotted window.

## [2.6.1] - 2026-10-10

### Removed

- Team mode and Supabase. The app works on projects saved on this computer only.

### Fixed

- Builds no longer carry values from a developer's local environment file.

### Changed

- The Windows installer is built by GitHub Actions: the bathymetry file from
  NOAA's ETOPO 2022 grid, the frontend, the backend bundle and the installer,
  with a check of what the installer contains.

## [2.6.0] - 2026-10-10

### Added

- A user manual with marked-up screenshots of every screen, what each analysis
  computes and how to read each plot. It opens from Help, User manual, and with F1.
- Hover help on every control, with an on and off choice in Preferences.
- A guided tour of the screen and a workflow guide for the common jobs, offered
  by a welcome card on first use.
