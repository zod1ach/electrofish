# About these models

This document describes the physics behind each analysis in the Run Builder's
**Analysis** dropdown, one section per analysis, in the order the catalogue
(`frontend/src/lib/analyses.ts`) lists them. It was written by reading the
implementation.

Each section states **what the code computes**, the **assumptions** that follow
from that, and a **References** list. Most references are still to be added: the
numerical core is a port of the group's MATLAB routines, and the papers and
standards those routines implement will be supplied by the authors. They are not
filled in by inference.

> **Status of this document.** It is a description of the code as written, not a
> validation of it. Where the code and a paper might disagree, the code is what is
> documented here.
>
> **Parity with the MATLAB code.** `backend/tests/matlab_updated_ref.py` is an
> independent line-by-line transliteration of the `.m` files (no shared code with
> `calculations/`), and `backend/tests/test_matlab_updated_parity.py` checks every
> field component, the sheath and armour factors, the equivalent armour thickness
> and the DC maps against it to 1e-9 relative, at 60 random points over a full lay
> length, for the `main_code_field_plots.m` cable and for a second geometry at
> 60 Hz with counterlay armour.

### Relation to the MATLAB code

The implementation follows the group's MATLAB code in `MATLAB_Updated/`:
`main_code_field_plots.m` and the functions it calls.

| Item | Implementation | Notes |
|---|---|---|
| Sheath factor | complex `R_s / (R_s + jX_s)` | its magnitude is `√(1 − 1/(1 + (R_s/X_s)²))`, and it scales all three phases alike |
| Non-magnetic E | `E = −∇V − jωA`, `V` from `a_n_nonmag.m` | at the default cable, \|E\| is about 7 % lower than `−jωA` alone |
| Armour transverse permeability `µ_t` | fitted curve in the filling ratio `d_f/s_f` (`armour_reduction_factor_n.m`) | — |
| Armour longitudinal permeability `µ_l` | `4µ_r I₁/(k d_f I₀)`, diluted by the wire area factor `π(d_f/2)²/(t s_f)` | — |
| Armour thickness `t` | **derived**: `t = (−0.8375 (d_f/s_f)² + 1.7125 (d_f/s_f)) d_f` (lines 433-434) | 4.89 mm by default; not an input |
| Harmonics | fixed at 10 (`N_calc = 10` in the MATLAB) | not an input |
| `lay_factor` sign | `+lay_factor`, as in both armour functions of `MATLAB_Updated/` | see section 1b |
| Line plots | B **and E** against distance from the cable surface (both sides), around the cable (cable surface by default) and along the cable over one lay length, one curve per current | see section 1a |
| DC | bipole, monopole or monopole with return; angle perturbation map; contour where the cable field equals the Earth field | see section 2 |

Parts of the MATLAB code that are deliberately not implemented:

- **`p_c = 2750` in `main_code_field_plots.m` (line 40).** Its z-plots run 0–2750 m,
  so the script was run with that value, but a 2.75 km lay length makes the cores
  almost straight. The value is a unit slip for 2.75 m; the app's default is
  2.75 m, and the parity tests use 2.75 m.
- **`sheath_armour_reduction_factor.m`** (sheath plus armour reactance `L_sa`) is
  defined but never called by `main_code_field_plots.m`, which uses
  `sheath_reduction_factor` for both cable models; the app does the same. Note
  that in that function the sixth fitted coefficient is named `f`, which
  overwrites the frequency before the final line
  `R_s/(R_s+1i*X_s+1i*2*pi*f*L_sa)` — so as written its armour reactance uses
  f = 1.2946 Hz, not the supply frequency. (`armour_reduction_factor_n.m` has the
  same shadowing but forms `k` before it, so it is harmless there.)
- **COMSOL** (`comsol_*.m`, `comsol_mesh_grab.mph`) is only used for the triangular
  mesh the MATLAB plots the DC bipole on; the app evaluates the same closed-form
  field on its own graded polar mesh (below). `main_code_wireframes.m` (3-D cable
  drawings) is not implemented; the app has no 3-D rendering.
- The MATLAB's four example locations (Northern Norway, Southern SNS, SE Australia,
  Vietnam) are hard-coded Earth fields; the app takes the Earth field from the
  World Magnetic Model at the cable's location (or typed values). The parity
  tests check all four.
- For the monopole, the MATLAB draws the field-equality contour at
  `|B_cable|/|B_earth| = 1.5` (bipole: 1). The app draws `= 1` for every
  configuration, the level the contour's meaning ("cable field equals Earth
  field") implies.

### Where the maps are sampled

The field functions are evaluated pointwise, never interpolated, but a map is
still a set of samples. The field changes fastest next to the cable, so a uniform
grid leaves the steepest part of the map coarse: in one of the golden test cases,
a uniform 50 × 50 grid gives a peak |B| of 1381 µT, against 2090 µT on the cable
surface itself.

The maps therefore use a **graded polar mesh** (`backend/calculations/mesh.py`):

- rings start *at* the cable surface (HVAC) or are refined at both edges of every
  conductor (DC), `h0` apart — 1 mm, 0.25 mm or 0.05 mm for the standard, fine and
  ultra presets — and grow by a fixed ratio (5 %, 3 %, 2 %) to a cap of 1/60,
  1/120 or 1/240 of the reach;
- spokes are uniform: 360, 720 or 1440 for HVAC; 360, 480 or 720 for DC;
- the mesh reaches the window's furthest corner; nodes more than one step beyond
  the window are left out of the map, and every reported extreme uses the window
  exactly.

On screen the map is drawn per pixel from the mesh, interpolated in the mesh's own
(r, θ), so neither mesh cells nor bitmap pixels show at any zoom.

The mesh decides where the field is sampled, not how it is computed. A test keeps
898 map samples from a uniform-grid evaluation
(`backend/tests/fixtures/cartesian_points_2026-10.json`) and checks that the exact
evaluator reproduces each one at its (x, y) point. The reported peaks do not rely
on the mesh nodes alone:

- **HVAC peak |B| / |E|** include the cable surface, which is the mesh's first
  ring (standard and fine agree to 4 × 10⁻⁶).
- **DC peak |B|** is evaluated on the conductor surfaces directly
  (`field_analysis.dc_surface_peak`). The 2-D field of line currents is the gradient
  of a harmonic potential, so |B| has no maximum inside the region outside the
  conductors; it peaks on a conductor surface (for touching bipole cables, where
  they meet: 2 × µ₀I/2πr). The value therefore does not depend on the mesh.

**Values along a line** (the Measure tool's CSV) are not read off the map: the
backend re-evaluates the run's own model at every point of the line
(`POST /runs/{id}/line`), so a cable-centre-outwards profile is exact whatever the
mesh.

**The drawn AC cores** sit where the field puts them. Every term of the solution
carries n(φ0_k − φ + Ωz), so core k crosses the plotted plane at φ = φ0_k + Ωz on
the helix radius; the |B| peaks just outside the helix follow those angles at every
z (tested at z = 0, 0.3, 1.375 and 2 m). The drawn core radius is not a model
input: it is the largest that fits.

---

## 1a. HVAC cable — cross-section field map (non-magnetic)

*Analysis id `hvac-cross-section` · backend `api/hvac_nonmagnetic.py` (plots and
results built by `api/hvac_common.py`) · `POST /api/hvac-nonmag/calculate`*

### What it computes

A three-core AC cable is modelled as **three current-carrying helices** of radius
`R_h = s / √3` (derived from the conductor spacing `s`; not an input) wound with
conductor lay length `p_c`, giving a helical pitch `Ω = 2π / p_c`. The
three conductors carry balanced currents at phases 0, 2π/3 and 4π/3. The supply
frequency is **50 or 60 Hz** (any other value is rejected).

1. **Sheath reduction.** The phase currents are scaled by the complex sheath
   reduction factor `R_s / (R_s + jX_s)` with `X_s = 4π f × 10⁻⁷ ln(2s/d_s)`
   (`calculations/armour.py: sheath_reduction_factor`, port of
   `sheath_reduction_factor.m`). The run reports its magnitude
   (`sheath_reduction`) and phase (`sheath_reduction_phase_deg`).
2. **B field.** `B_three_helices` evaluates the cylindrical components
   `B_r`, `B_φ`, `B_z` as a sum over **10 harmonics** of products of modified
   Bessel functions `Iₙ` and `Kₙ` of argument `n r Ω`, weighted by `sin`/`cos` of
   `n(φ₀ₖ − φ + Ω z)` for each conductor `k`. The reported quantity is the **peak
   resultant |B|** over the plotting window, in µT.
3. **E field.** `E = −∇V − jωA` (`E_three_helices_nonmag`, port of
   `E_three_helices_nonmag.m`): the induced field from the vector potential
   `A_three_helices`, plus the gradient of a scalar potential `V`
   (`V*_three_helices_nonmag.m`) whose coefficients `a_n` (`a_n_nonmag.m`) are
   fixed at the cable surface `r_AC`.
4. **Maps** of |B| and |E| over the cross-section at one axial plane `z`
   (default `p_c/2`, as the MATLAB evaluates "in the middle of the power core
   pitch").
5. **Profiles**, following plots 2–4 of the HVAC sections of
   `main_code_field_plots.m`, each with one curve per requested current
   (`profile_currents`; the MATLAB uses 600, 800, 1000 A; default here is the
   cable's own current):
   - |B| and |E| against **distance from the cable surface**, to the left
     (φ = 180°) and right (φ = 0°) of the cable. Beside the |B| curves, a
     **worst-case envelope**: the maximum over 24 planes spanning one whole lay
     length (`fa.radial_envelope`), because the helical geometry makes the field a
     function of `z`.
   - |B| and |E| **around the cable** on a circle — by default the cable surface
     `r = r_AC`, as the MATLAB; `r_azimuthal` moves it. Drawn polar, with a
     Polar/Linear switch.
   - |B| and |E| **along the cable**, `z` from 0 to `p_c` at the cable surface,
     φ = 0.
6. **Distance to level.** For each level in `levels_uT` (default 1, 10, 100 µT)
   the radial distance from the cable axis at which `|B|` first falls below that
   level on the right-hand side (`fa.distance_to_levels`).
7. **Burial.** With **Buried** on and a burial depth `d` (seabed down to the cable
   centre), the seabed is the line `y = +d` drawn on every map, and |B| and |E|
   are plotted along it (`seabed_profile`, `seabed_profile_e`) with their peaks in
   the results.
8. **Worst-case reach.** For each |B| level (and each |E| level in `levels_uVm`,
   in µV/m, when given) the furthest the level reaches **in any direction and
   anywhere along one lay length**, with the direction it reaches furthest
   (`worst_distance_to_level_*`, `worst_direction_to_level_*`). Every term of the
   solution turns by `Ω dz` as the plane moves along the cable, so over one lay
   length a point at radius `r` passes every value on the ring of radius `r`:
   the largest value on each ring (360 spokes) at one plane stands for the whole
   lay length (`lay_length_max`). The search runs past the plotted window to
   100 m, and a reach is never reported shorter than the radial profile's.
9. **Seabed width above each level.** Along the seabed line (the seabed over a
   buried cable, the cable's base when it is not buried), searched past the plot
   window, the width over which the largest value over one lay length is at or
   above each level, with where it starts and ends (`seabed_width_*`,
   `seabed_exposure`).
10. **The field above the cable.** |B| and |E| straight up from the seabed over
    the cable, again the largest over one lay length, up to the sea surface when
    a `water_depth` is given (else to `r max`), with the height up to which each
    level is reached (`field_above`, `field_above_e`, `water_column`).

### Assumptions

- Infinite, straight, uniformly helical cable; no terminations, joints or bends.
- Balanced three-phase currents of equal magnitude `I_AC`, sinusoidal steady
  state at 50 or 60 Hz. No harmonics of the supply, no unbalance.
- Free space outside the cable: **no seawater or seabed material**. `µ = µ₀`
  and conductivity is not modelled in the surrounding medium, so there is no eddy
  current screening from the environment and no skin-depth attenuation with
  distance. The result is therefore conservative for a buried or submerged cable.
  **Burial is geometry only**: it places the seabed line and the along-seabed
  profile; the sediment is given no electrical properties.
- The sheath effect is a **scalar reduction factor on the phase currents**, not a
  distributed eddy-current solution.
- The harmonic sum is truncated at 10 harmonics, as in the MATLAB. Convergence is
  not checked at runtime; the truncation error grows near the cable surface where
  the higher harmonics matter most.
- Results are evaluated at one axial position `z` (default `p_c/2`), reported in
  the plot subtitle. The radial envelope and the along-the-cable profile are the
  quantities that cover the whole lay length.

### References

- Authorship of the source MATLAB routines (`B_three_helices.m`,
  `A_three_helices.m`, `E_three_helices_nonmag.m`, `a_n_nonmag.m`) and the
  publication they implement — to be added.
- The paper or standard the three-helix Bessel-series solution comes from, and
  the boundary condition behind the scalar-potential coefficients `a_n` — to be
  added.
- The origin of the sheath reduction expression (`sheath_reduction_factor.m`),
  which appears to be a standard cable-sheath bonding formula — to be added.
- Validation data (measurements or FEA) the port has been checked against, if
  any — to be added.

---

## 1b. HVAC cable with magnetic armour

*Backend `api/hvac_magnetic.py` · `POST /api/hvac-mag/calculate` · selected by the
**Magnetic armour** switch on an HVAC cable file*

### What it computes

Everything in section 1a, with the armoured series `B_three_helices_armour` and
`E_three_helices_armour` (`E = −∇V − jωA`, coefficients from `a_n.m`), which apply
a per-harmonic **armour reduction factor** (`calculations/armour.py:
armour_reduction_factor_n`, port of `armour_reduction_factor_n.m`, "Method 2")
inside every harmonic. For each harmonic `n`:

- the wire spacing along the layer `s_f = π d_A / (N √(1 + (π d_A/p_A)²))` and the
  **equivalent armour thickness** `t = (−0.8375 (d_f/s_f)² + 1.7125 (d_f/s_f)) d_f`
  (`equivalent_armour_thickness`, `main_code_field_plots.m` lines 433-434) —
  derived rather than entered; 4.89 mm for the default armour, not a field on the
  form and reported in the results as `armour_thickness_m`;
- a complex wavenumber `k = √(j 2π f µ_r µ₀ σ)` in the armour wire material;
- a **transverse permeability** `µ_t` from a fitted curve in `X = s_f/d_f − 1`
  with seven coefficients (0.4525, 0.3253, −0.3033, −1.4357, 0.8489, 1.2946,
  0.0291), scaled by `d_f/t`;
- a **longitudinal permeability** `µ_l = (µ_l₀ − 1)·(π(d_f/2)²/(t s_f)) + 1` with
  `µ_l₀ = 4 µ_r I₁(k d_f/2) / (k d_f I₀(k d_f/2))` — the wire material's value
  diluted by the fraction of the layer the wires fill;
- an armour lay angle `β_a = atan(π d_A/p_A) + lay_factor · atan(π d_A/p_c)`
  (`lay_factor` −1 unilay, +1 counterlay), whose `cos²`/`sin²` weights mix `µ_t`
  and `µ_l`;
- the permeance of the armour layer and of the space outside it, and from them
  the factor by which the layer reduces the `n`-th harmonic.

The relative permeability is complex (`mu_r_real + j·mu_r_imag`, default
100 − 50j), which is how magnetic loss enters.

### Assumptions

All of section 1a, plus:

- The armour is a homogenised layer of `N` round wires of diameter `d_f` laid at
  armour lay length `p_A` on mean diameter `d_A` — not individually resolved wires.
- Linear magnetics: a single complex `µ_r` independent of field strength. **No
  saturation and no hysteresis curve**, so high-current cases where the armour
  would saturate are not represented.
- The armour is modelled as a reduction factor on the source terms, not as a
  boundary-value problem with the armour geometry meshed.
- The phase currents use the plain sheath factor, as `main_code_field_plots.m`
  does; the sheath-plus-armour reactance of `sheath_armour_reduction_factor.m` is
  not used (see "Relation to the MATLAB code" above).

> **The `lay_factor` sign.** Both armour functions in `MATLAB_Updated/`
> (`armour_reduction_factor_n.m`, `sheath_armour_reduction_factor.m`) use `+` for
> the `lay_factor` term in `β_a`, and so does the port. Older versions of the
> group's MATLAB code are not consistent on this sign.
> `test_matlab_updated_parity.py::test_lay_factor_sign_is_plus_in_both_updated_sources`
> checks the MATLAB sources and pins the port to `+`.

### References

- Authorship of the source MATLAB routines (`armour_reduction_factor_n.m`,
  `a_n.m`, `B_three_helices_armour.m`, `E_three_helices_armour.m`) and the
  publication they implement — to be added.
- The publication behind the fitted transverse permeability, its seven
  coefficients, and the equivalent-thickness formula ("Method 2" in `armour_reduction_factor_n.m`) — to be
  added.
- The source and justification of the default complex `µ_r = 100 − 50j` and
  `σ = 4.03 × 10⁶ S/m` for the armour steel — to be added.

---

## 2. DC cable — cross-section field map

*Analysis id `dc-cross-section` · backend `api/dc_bipole.py` ·
`POST /api/dc-bipole/calculate` · follows the "DC cables" section of
`main_code_field_plots.m`*

### What it computes

1. **Cable configuration** (`cable_config`, chosen on the cable form;
   `fa.dc_layout`):
   - **bipole** — two infinite straight conductors carrying `±I_DC`, touching
     (centres `2 r_DC` apart, as the MATLAB) unless a **pole spacing** is given on
     the cable form; an optional second circuit at `circuit_separation` metres
     with the same or opposite pole order;
   - **monopole** — one conductor at the origin carrying `+I_DC`, the current
     returning through the sea or an electrode (MATLAB lines 972-976);
   - **monopole with return** — the main conductor (`r_DC`, `+I_DC`) and a
     separate, usually smaller, return cable (`return_radius`, default half of
     `r_DC`) carrying `−I_DC`, `return_spacing` apart (default touching),
     symmetric about the origin.
2. **Cable field.** Superposition of the Ampère line-source field
   `B = µ₀ I / (2π ρ)` from each conductor, giving `Bx`, `By` on the grid (MATLAB
   lines 770-775). Points inside a conductor are masked to null, and each
   conductor is drawn at its own radius.
3. **Earth field** (when the **Background geomagnetic field** switch on the cable
   form is on; see the note after this list). The Earth-field vector `(X north, Y east, Z down)` in nT is
   rotated into cable coordinates using the cable **azimuth** (`cable_angle`, from
   true north towards east) and **inclination** (`cable_slope`) — `x_hat_cable`,
   `y_hat_cable`, `z_hat_cable` of lines 748-757 — and added to the cable field.
4. **Magnitude perturbation** `log₁₀(|B_total| / |B_earth|)` (lines 816-828), with
   the contour where the cable's own field equals the Earth's drawn over it.
5. **Direction perturbation** — the angle between the total field and the
   undisturbed Earth field, `acos(B_total·B_earth / (|B_total||B_earth|))`, 0–180°
   (lines 888-890; "Phase Shift" in the MATLAB).
6. **Anomaly** in nT: `|B_total − B_earth|`, which is the cable's own field.
7. **Profile** of |B| against distance from the cable surface, both sides of the
   cable group, one curve per requested current (lines 919-932; the MATLAB uses
   1000, 1500, 2000 A), and the distance-to-level figures.
8. **Field and cable directions**: the field's declination and inclination, the
   angle between the horizontal field and the cable line in plan, the full 3-D
   angle between the field and the cable axis, and the field resolved along,
   across and vertical to the cable (`fa.field_cable_geometry`), drawn as a
   compass in the app.
9. **Burial** as in section 1a: the seabed line on every map, and |B| and the
   direction change along the seabed.
10. **Scalar anomaly ΔF.** `ΔF = |B_total| − |B_earth|` in nT, the change in
    total-field intensity a magnetometer records, as a signed map centred on
    zero (`scalar_anomaly`), and the size of its gradient across the section,
    `|∇ΔF|` in nT/m (`scalar_anomaly_gradient`), from the analytic gradient of
    the line-current field (`fa.dc_line_field_gradient`; there is none along an
    infinite cable). ΔF is formed as `(2 B_earth·B_cable + |B_cable|²) /
    (|B_total| + |B_earth|)`, equal to the difference but without losing a small
    anomaly to cancellation. Its largest and most negative values are reported.
11. **Worst-case reach** of each |B| level and each |ΔF| level
    (`anomaly_levels_nT`, 1, 5, 10 and 50 nT by default) in any direction from
    the cable group: the largest value on rings of 360 spokes, searched out to
    100 km, with the direction it reaches furthest.
12. **Seabed width above each level** of |B|, of the direction change
    (`angle_threshold`, 1° by default: the disturbed width) and of |ΔF|, along
    the seabed line searched past the plot window.
13. **The field above the cable.** |B|, the direction change and ΔF straight up
    from the seabed over the cable centre, and the compass deviation when a
    `water_depth` is given, up to the sea surface (else to `r max`), with the
    height each level reaches (`field_above`, `field_above_angle`,
    `water_column`).
14. **Effect against the cable's heading.** The same cable at the same site laid
    at every bearing from 0° to 355° in 5° steps, the Earth's field turned into
    each bearing's cable frame: the largest direction change along the seabed
    and, with a water depth, the largest compass deviation at the sea surface,
    drawn as a compass rose with north at the top and the file's own heading
    marked (`heading_rose`), and the headings that give the largest and smallest
    effect (`rose_*`). The field the cable adds depends on the angle between the
    cable and the Earth's field, so this shows how much the route's bearing
    matters at that site.

**Background geomagnetic field switch** (`include_earth`, on the cable form;
files without the key include it). With it **on**, everything above is computed.
With it **off**, the Earth field, the cable's azimuth and inclination and the
location are not used (the form hides them) and only the cable's own field is
computed: its map, the profile and distance-to-level figures (items 1, 2, 7), the
burial line, the worst-case reach and seabed width of each |B| level, and
`max_cable_uT`; the results carry `earth_field_included: false`. Everything that
compares the cable with the Earth's field is omitted: the total field, the
magnitude and direction perturbations, the anomaly and ΔF, the field and cable
directions, the compass deviation and the heading rose. The route profile and the
area map need the Earth's field and refuse to run on a file that has it off, with
a message saying so. A new file starts with the switch off in a Basic project and
on in an Advanced one.

### Assumptions

- Infinite straight parallel conductors; the field is two-dimensional. Route
  curvature, depth changes and end effects are not in this analysis (see
  section 3).
- **Steady DC**: no ripple, no harmonic content, no transient. Nothing is induced
  in the sea or seabed, and there is no screening by the surrounding medium.
- For a monopole the return path (sea or electrode) carries no field in this
  model: only the cable conductor is a source. With a return cable, the whole
  current returns in it.
- The Earth field is uniform over the whole cross-section window and constant in
  time (one Earth-field value per run).
- The direction perturbation is the full 3-D angle; it is not split into
  declination and inclination changes.

### References

- A preferred citation for the line-source superposition treatment, or a note
  that it is taken as textbook Ampère — to be added.
- The source (survey or site) of the default cable bearing 15.119° and the
  default Earth-field components (9578 / 2588 / 53601 nT), which are the
  MATLAB's Northern Norway example — to be added.
- The guidance document, if any, behind the `log₁₀` perturbation-ratio and the
  angle-perturbation presentations — to be added.
- Any standard followed for compass-deviation assessment near HVDC cables — to
  be added.

---

## 3. DC route profile along a WMM line

*Analysis id `dc-route-profile` · backend `api/cable_3d.py` ·
`POST /api/cable-3d/calculate` · needs a WMM **line** file as a secondary input*

### What it computes

A DC cable's own field is the same at every point of a route: the conductors,
their spacing and the current do not change. What changes along the route is
everything that field is added to — the Earth's field, the cable's heading and
slope relative to it, and how far below the sea surface the cable lies. The
route profile samples the route and reports those changes. Every sample is a DC
cross-section of section 2 with that sample's inputs: the same conductor layout
(`fa.dc_layout`), the same line-current field (`fa.dc_line_field`) and the same
rotation of the Earth's field into the cable frame (MATLAB lines 748-757), so a
route sample and a cross-section run with those inputs agree exactly
(`tests/test_route_profile.py` checks it to 1e-9).

1. **Route.** The polyline is resampled every `step_size` metres along great
   circles (haversine, IUGG mean radius, `calculations/geo.py`). The heading at
   each sample is the local route direction (`bearing_mode = "route"`) or the
   file's cable azimuth (`"fixed"`).
2. **Seabed.** The built-in world relief model (section 7) gives the seabed
   elevation at each sample, hence the water depth and the cable's slope: the
   cable follows the seabed, and a seabed rising along the route gives a
   positive slope (the frame tilts the cable axis up for a positive
   `cable_slope`: `z_hat_cable` has a down component of `-sin(slope)`). With
   `bathymetry = "none"` a fixed `water_depth` can be given instead, or none.
   In fixed-bearing mode the slope is the file's.
3. **Earth's field.** The WMM at each sample's position and the run's date.
4. **The cable's peak field** is evaluated on the conductor surfaces
   (`fa.dc_surface_peak`): |B| of line currents has no maximum away from the
   conductors. *Earlier route profiles took a maximum over a grid that started
   at 1.1 times the furthest conductor centre — inside the conductors of a
   bipole or a monopole with a return cable — and reported a touching bipole's
   peak as 31,746 µT instead of 6,667 µT. Their plots of that maximum along the
   route were flat lines by construction.*
5. **Seabed corridor.** Along a line across the cable at the seabed — the
   burial depth above the cable centre for a buried cable, the cable's base for
   a surface-laid one — out to a half-width either side: the change in the
   field's **direction** (the angle between total and Earth field, as section 2)
   and **strength** (log₁₀ |B_total| / |B_earth|), at every sample. The
   half-width is automatic unless given: far enough that the cable's own field
   has fallen to 1 % of the Earth's (about 500 nT), rounded up to a round
   length. Per sample, the largest direction change and the width of seabed
   where it exceeds `angle_threshold` (1° by default).
6. **Sea-surface corridor** (when there is a water depth): the same line at the
   sea surface above the cable, giving the **compass deviation** — the turn of
   the horizontal field, positive towards east, which is what a vessel's
   compass sees — the direction change, and the cable's own field there. Land
   samples have no sea surface.
7. **Reference ring.** The largest |B_total| / |B_earth| and direction change on
   a ring `eval_distance` (1 m) from the cable axis, skipping any part of the
   ring inside a conductor.
8. **Scalar anomaly ΔF.** At every level, ΔF = |B_total| − |B_earth| in nT:
   the change in the total-field intensity, which is what a total-field
   magnetometer records. It is the same total field the strength change uses,
   given as a difference rather than a ratio, so no new physics is involved.
9. **Installation along the route** (`cover_segments`, optional). Stretches
   given by distance along the route override the cable file's burial: buried
   at their own depth (seabed down to the cable centre), laid on the seabed, or
   on the seabed under a rock berm of a given height. The seabed corridor of
   each sample is then measured at that sample's own level — the seabed above a
   buried cable, the cable's base for a surface-laid one, the top of the rock
   for a berm — while the water depth (and so the sea surface) is still measured
   from the natural seabed. Over a berm the line runs level across the corridor
   at the rock's height, which overstates the field a little beyond the berm's
   edges: the conservative choice. A stretch that leaves the cable above the
   seabed, or rock that does not cover it, is refused.
10. **Sensor level** (`sensor_height`, optional). A third line across the cable,
    at a height above the seabed or a depth below the sea surface: for a
    magnetometer, a towed sensor or an AUV. It carries the same quantities as the
    sea surface (compass deviation, direction change, the cable's own field and
    ΔF), with its own corridor maps, and is left out wherever it would be out of
    the water.
11. **Summary by distance.** From every sample (not only the stored ones), the
    route in stretches of `summary_bin_km` (1 km by default; longer on routes
    that would need more than 2,000 rows): the disturbed length (where the
    disturbed seabed width is above zero), the mean and largest width, the
    disturbed area (the width integrated along the route), and the largest
    values at each level, with the route's totals. Each sample stands for the
    length of route around it, half a step at the two ends, so the stretches add
    up to the route.

The corridors are stored as maps of distance along the route against offset
across the cable (at most 480 positions along the route), with colour ranges
running to the 98th percentile so the few values at the cable surface do not
flatten the rest. The **route explorer** in the run's Plots tab draws the
cross-section at any point of the route from the stored samples, with a
TypeScript copy of the same formulas (`frontend/src/lib/route-field.ts`) on the
same graded polar mesh as the DC cross-section maps (`frontend/src/lib/section-mesh.ts`,
a copy of `calculations/mesh.py`), so the conductors stay round at any zoom; both
copies are pinned to the backend by `tools/make_route_field_fixture.py` and tests
on both sides. Every plot the run stores is shown there once: the corridor maps
behind its level and quantity switches, the profiles along the route as strips.

Every cross-section is drawn to scale, one metre the same length on both axes,
so a conductor is a circle at any zoom. At the seabed the window is the seabed
corridor's width framed round the cable. At the sea surface it is the water
column above the cable, from just below the cable to just above the surface
and twice as wide as it is tall: the surface corridor is often ten times wider
than the water is deep, and drawn to scale that would leave a sliver with the
cable lost in it. The width disturbed at the surface is read from the profiles
along the route, which span the whole corridor.

Two 3D views go with it. The route overview shows the seabed, the route and the
corridor with the vertical and cross-cable exaggerations printed under it (the
latter, left automatic, follows the zoom); it stops zooming in where the relief
model's 60 arc-second spacing stops holding detail. The close-up shows the
chosen point at true scale, in metres: the cross-section as the front face of a
cutaway, drawn from the same graded mesh and coloured as the 2D map, the cable
running back from it, and the explored level (the seabed or the sea surface)
carrying the field it sees, with the width disturbed past the threshold
marked. The model is two-dimensional, so the level is the cross-section's
profile carried along a straight stretch of cable; the along-route slope is not
drawn.

At the chosen point the explorer also shows how the disturbance would change
with the cable on any heading: the largest direction change at the seabed and
the largest compass deviation at the sea surface (and the sensor level), for
bearings all the way round in 5° steps, as a compass rose with the route's own
heading marked and the worst and least headings listed. The rose draws the
level being explored (a direction change of ~150° at the seabed and a deviation
of a thousandth of a degree at the surface cannot share one radius); the list
gives all of them. Only the heading changes; the Earth's field, depth and
installation stay those of the point.

Two points can be compared: one is pinned as A, another chosen as B, and a
pop-up shows, for each quantity, the cross-sections at A and at B side by side
with their difference A − B below, and the two profiles across the cable at
the level being explored on one plot beside their difference, with a table of
the conditions at each point (water depth, heading, slope, the Earth's field
and its direction, the largest disturbances and the disturbed width). Both
cross-sections are evaluated on one mesh, so the difference is taken node by
node, and at the sea surface the window is sized for the deeper point; each
profile is at its own point's water depth. A and B share one colour range, and
the colour ranges run to the 98th percentile by area over the window, not over
the mesh's nodes, which crowd round the conductors. Plots that are the same at
both points are left out: the cable's own field, for one, does not depend on
where along the route it is (though at the sea surface it does, through the
depth).

### Assumptions

- Everything in section 2 applies at each sample: the cable is locally straight
  and infinite, so bends are ignored within a sample. That holds where the bend
  radius is much larger than the distances looked at.
- The seabed is level across the cable at each sample (no cross-slope). The
  relief model's 60 arc-second grid (about 1.8 km) smooths out smaller features
  and the steepness of short slopes.
- Water depth is measured from mean sea level (EGM2008); tides are ignored.
- One WMM evaluation per sample at a single date. Crustal anomalies, diurnal and
  storm-time variation are not modelled.
- Spherical Earth for distances and bearings; route length is horizontal, so
  slope does not lengthen the route.
- Sample spacing is uniform; features shorter than `step_size` are missed.

### References

- NOAA National Centers for Environmental Information (2022): ETOPO 2022 Global
  Relief Model, doi:10.25921/fd45-gt74 — the bathymetry.
- Confirmation that the resampling and bearing convention match the group's
  MATLAB route tool, and which version — to be added.
- A citation for the reference-ring distance convention (why 1 m) — to be added.

---

## 3b. DC cable area map over a WMM grid

*Analysis id `dc-area-map` · backend `api/dc_area_map.py` ·
`POST /api/dc-area-map/calculate` · needs a WMM **grid** file as a secondary input*

### What it computes

Before a route is drawn, the question is where in an area a cable would disturb
compasses and the seabed field least. The area map lays the cable level on the
seabed at every point of a longitude/latitude grid over the WMM grid file's area
(both bounds included, at most 10,000 points) and treats each point exactly as
one sample of a route profile (section 3): the same conductors and line-current
field, the same rotation of the Earth's field into the cable frame, the same
lines across the cable at the seabed and at the sea surface, the same automatic
corridor half-widths. At each point the WMM gives the Earth's field and the world
relief model the water depth (or a fixed depth is used). Along the two lines it
records the largest direction change at the seabed and the width of seabed where
it passes the threshold, the largest compass deviation at the sea surface, the
cable's own field there, and the largest |ΔF| at both levels.

The cable's heading is either the file's own bearing everywhere, or the worst at
each point: bearings 0–360° are tried in steps (10° by default) and the largest
value is kept, with the bearing that gave it as maps of their own. The
cable's own field on the seabed line does not depend on the point or the
heading, so it is computed once; only its sum with each point's Earth field
changes. `tests/test_area_map.py` checks a point against the route profile's
own formula (`section_values`) at the same inputs.

The colour scales run from zero to the 98th percentile of each map, or from the
2nd to the 98th when every value sits far from zero: for a surface-laid cable
the seabed line touches the conductors, so the seabed maps are near their peak
everywhere and a scale from zero would show one colour. The heading maps carry
no contour lines, a bearing being a category rather than a level. A blank date
is the day of the run, recorded in the run's provenance.

### Assumptions

- Everything in section 2 applies at each point, and the cable lies level (no
  slope) with the seabed level across it.
- Water depth comes from the same 60 arc-second relief model as the route
  profile; within a few kilometres of a coast it is unreliable, and there the
  sea surface is barely above the cable, so sea-surface values are left out where
  the water is shallower than a limit (10 m by default).
- One WMM evaluation per point at a single date, at sea level.
- With the worst heading, a narrow worst case can fall between two of the
  bearings tried; a finer step narrows the gap.

### References

- As section 3: ETOPO 2022 for the bathymetry, the WMM for the Earth's field.

---

## 4. Geomagnetic grid map

*Analysis id `wmm-grid-map` · backend `api/wmm_geomag.py` ·
`POST /api/wmm/grid`*

### What it computes

Evaluates the **World Magnetic Model** on a regular latitude/longitude grid over
the file's bounding box at the chosen resolution (0.25°, 0.5° or 1°) and date,
via the `pygeomag` package, and returns heatmaps of:

- `F` — total field intensity,
- `H` — horizontal intensity,
- `D` — declination,
- `I` — inclination.

### Assumptions

- **WMM2025 coefficients**, valid 01/01/2025 – 31/12/2029. Dates outside that
  window are rejected with a message rather than silently extrapolated; the run's
  provenance card records the model and its life span.
- Altitude is fixed at 0 (sea level / ellipsoid surface).
- The WMM is the **main field plus secular variation only**: it does not include
  crustal anomalies, external (ionospheric/magnetospheric) fields, or diurnal and
  storm-time variation. Its stated uncertainty is the relevant error bar, not the
  grid resolution.
- Grid points are independent lookups; no interpolation between them is used for
  the reported values.

### References

- The formal WMM2025 citation (NOAA NCEI / BGS technical report) and the
  uncertainty figures to quote alongside `F`, `D` and `I` — to be added.
- A cross-check of `pygeomag` against the official NOAA test values. One such
  check is in `backend/tests/test_physics_analytic.py`; whether it is the value
  to rely on is to be confirmed.

---

## 5. Geomagnetic route profile

*Analysis id `wmm-line-profile` · backend `api/wmm_geomag.py` ·
`POST /api/wmm/line`*

### What it computes

The same WMM evaluation as section 4, but along an interpolated transect: the
waypoint polyline is resampled to `n_points` (default 200), each point is looked
up, and `F`, `H` and `D` are plotted against **haversine** distance along the
line.

### Assumptions

- All of section 4.
- Linear interpolation between waypoints in latitude/longitude — a rhumb-like
  path, not a great circle. Over the leg lengths this tool is used for the
  difference is small, but it is not a geodesic.
- Distances are horizontal, spherical-Earth haversine.

### References

- As section 4.

---

## 6. Batch field sweep

*Analysis id `batch-sweep` · backend `api/run_engine.py` ·
`POST /api/local-projects/{project_id}/runs`*

### What it computes

Not a physics model: an orchestration of one of the analyses above over every
file in a batch folder. For each generated file it runs the underlying
calculator, records `peak_b` and `peak_e`, and builds summary charts of peak
value against each swept parameter. Location batches additionally sweep position
and date, producing one series per date.

### Assumptions

- Exactly the assumptions of whichever model the batch is built on (sections 1a,
  1b or 2).
- Each run is independent: **no interaction between cables** is modelled across
  a sweep, and a location sweep does not accumulate exposure along the route.
- Peak values are the maximum over the plotting window actually used, so two runs
  are only comparable if their windows and grid resolutions match. The run's
  provenance records both.

### References

- None expected. If batch results are quoted in a report, the presentation
  convention used is to be added here.

---

## 7. Bathymetry map

*Analysis id `bathymetry-map` · backend `api/bathymetry.py` ·
`POST /api/bathymetry/patch` · input: a Bathymetry area file*

### What it computes

The built-in world relief model is NOAA's **ETOPO 2022** surface elevation at
60 arc seconds (21,600 × 10,800 nodes, about 1.8 km), converted by
`backend/tools/build_relief.py` into a tiled file the app reads tile by tile
(`calculations/relief.py`). The analysis samples it bilinearly on a regular
longitude/latitude grid over the file's area and returns the elevation map
(negative below sea level) with the lowest and highest points, the share of the
area under the sea and the mean water depth. The map is drawn in relief colours
with sea level fixed at the middle of the palette, and with the ground's aspect
at its middle latitude. Land below sea level (polders) is coloured as seabed:
the model holds elevations, not a coastline. The DC route profile samples the
same model along its route.

### Assumptions

- The model's resolution limits what can be seen; a finer grid does not add
  detail beyond it.
- Elevations are rounded to whole metres in the stored file (the model's own
  vertical uncertainty is metres on the shelf and tens of metres in the deep
  ocean), relative to the EGM2008 geoid.

### References

- NOAA National Centers for Environmental Information (2022): ETOPO 2022 15
  Arc-Second Global Relief Model, doi:10.25921/fd45-gt74. Public domain.

---

## How this document appears in the app

Each `AnalysisDef` in `frontend/src/lib/analyses.ts` carries three optional
fields alongside its one-line `description`:

- `method?: string` — the **What it computes** section above, compressed to a
  paragraph;
- `assumptions?: string[]` — the load-bearing entries from **Assumptions**;
- `references?: { text: string; url?: string }[]` — the **References** list, with
  every reference that is still to be added shown as an explicit placeholder
  line. **No citation is invented.** A fabricated citation in a research tool is
  worse than an admitted gap, so when a reference is added here, replace the
  matching placeholder in `analyses.ts` with the same citation.

`frontend/src/components/run/run-about-model.tsx` renders them as a collapsed
**"About this model"** panel under the Analysis dropdown
(`run-analysis-section.tsx`), closed by default and shown in review mode too, so
a stored run can still explain what it computed. The dropdown's `description`
stays a one-liner about the *output*; the panel carries the method, so the two do
not repeat each other.

**Keep this document and `analyses.ts` in step.** This file is the long form and
the place where the open questions live; the catalogue is the summary the app
shows. A change to the physics belongs in both.

The same text is not shown on the run's **File Info** tab, so it is not included
in an exported run.
