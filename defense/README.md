# Defense manuscript: Chapters 4–7 and diagrams

This folder is in `.gitignore` and stays local.

## Full paper (start here)

| File | What it is |
|---|---|
| `paper/MENRO_Capstone_Paper.pdf` | The complete paper: title page, Executive Summary, Chapters 1–7, references and appendix placeholders (73 pages) |
| `paper/MENRO_Capstone_Paper.docx` | Word version of the paper, converted with Pandoc (Times New Roman 12 pt, 1.5 spacing) |
| `paper/MENRO_Capstone_Paper.tex` | The whole paper as one `.tex` file, for upload to Overleaf together with `paper/figures/` |
| `paper/main.tex` and `paper/chapter4.tex` to `paper/chapter7.tex` | **The sources to edit.** After editing, run `python build.py` in `paper/` to regenerate the `.tex`, PDF and Word files. |
| `paper/figures/` | All diagram PNGs plus your original RAD figure and Gantt chart. Put screenshots in `figures/screens/` under the names shown in the PDF placeholders; the next build includes them automatically. |

Build tools installed for this: **MiKTeX 25.12** (pdflatex, set to install missing packages automatically) and **Pandoc 3.14**.

The Word file is a conversion, so check the table borders and image sizes in Word before submitting. The PDF is the reference layout. References are numbered in IEEE order of first citation automatically when you build.

## Panel revisions (2026-11-29)
- All diagrams are black and white (the generator forces white fills and black lines).
- One diagram per type: the 7 use case pages and the 3 activity diagrams were each merged into one complete diagram.
- DFD Level 1 is the diagram from the paper.
- Guest planters only register attendance with personal information (full name and contact number); they do not submit planting reports. The text and diagrams were changed to match. **Note:** the backend still has guest contribution endpoints (`/api/guest-events/session/contributions`).
- The service specification now explains why Resend is used.

## Contents

| Path | What it is |
|---|---|
| `chapters/chapter4.tex` | Chapter 4, Design and Methodologies (rewritten to match the corrected diagrams and the code) |
| `chapters/chapter5.tex` | Chapter 5, System Implementation and Development |
| `chapters/chapter6.tex` | Chapter 6, Results and Discussion (evaluation tables left empty for survey results) |
| `chapters/chapter7.tex` | Chapter 7, Conclusion and Recommendation |
| `diagrams/*.drawio` | New diagrams. Open them in draw.io desktop, app.diagrams.net, or the VS Code Draw.io extension. |
| `diagrams/png/*.png` | PNG exports of each diagram page, ready for Overleaf |
| `diagrams/_generator/` | Python scripts that produced the `.drawio` files (only needed to rebuild from scratch) |

### Using the chapters in Overleaf
1. Upload `diagrams/png/*.png` to a `figures/` folder in the Overleaf project.
2. Upload the screenshots to `figures/screens/` using the names in `chapter5.tex`, or change the names there.
3. Keep your existing RAD figure and Gantt chart. Name them `figures/rad-model.png` and `figures/gantt-chart.png`, or edit the two `\includegraphics` lines.
4. Replace the old Chapter 4 with `\input{chapter4}` and add `\input{chapter5}`, `\input{chapter6}` and `\input{chapter7}`.
5. Search for `[TO FILL` and `--` (the empty table cells). Those places need your data. Don't publish a placeholder as a result.

### Diagram files and pages
| File | Pages | Paper figure |
|---|---|---|
| `01-system-architecture.drawio` | 1 | Fig. 4.1 |
| `02-dfd-level-0.drawio` | 1 | Fig. 4.2 |
| `03-dfd-level-1.drawio` | 1 (the group's own DFD Level 1 from the paper, copied unchanged from `CAPSTONE 1_FINAL_FILES/DFD LEVEL_1 (MENRONEW).drawio`) | Fig. 4.3 |
| `04-use-case.drawio` | 1 (one complete diagram with include and extend; no generalized actor) | Fig. 4.4 |
| `05-activity-diagram.drawio` | 1 (one complete swimlane diagram: request → release → guest attendance → planting verification → survival monitoring) | Fig. 4.5 |
| `06-erd.drawio` | 1 | Fig. 4.6 |

The diagrams were built from the current code on branch `revise1`: backend `menrobackend` and frontend `menrosystem`, including the routes, role guards, Firestore collections and workflow rules.

## Diagram review: what was wrong in the submitted paper

| Figure | Problem | Fix |
|---|---|---|
| 4.1 Architecture | It shows **PostgreSQL** and a **Google Maps API**, but the system uses **Firebase** (Firestore, Auth, Storage) and **Leaflet with MapTiler/OpenStreetMap**. It shows Node v20 (the project requires Node 22–24). The text says the backend is on **Railway**, while the figure and Table 3.3 say **Render**. | Redrawn with Firebase, Leaflet/MapTiler, Resend e-mail and Google sign-in, and hosting on Vercel and Render. **Confirm Render is the real host.** |
| 4.2 DFD L0 | The figure itself was mostly right. The **text** describes "Barangay Officials/Volunteers" and the "Google Maps API" as entities, but the figure shows Participant, Guest Planter, Cloud Storage and OpenStreetMap. | Redrawn, and the text was rewritten to match. Resend e-mail was added. |
| 4.3 DFD L1 | Unreadable at page size: over 50 crossing flows. The text names stores (Seedlings, Reports) that don't match the figure. | Redrawn as 9 processes with 13 data stores, one row per process and no crossing lines, split over 2 pages. |
| 4.4 Use case | It includes **"Encode Assisted Seedling Request" (staff walk-in requests)**, but this branch has no such feature: only participants can create a request. It shows **Staff submitting survival monitoring and managing a "Permanent Sample"**. In the code, **participants** submit monitoring observations, Staff review them and the Admin approves them. Per-tree sample monitoring is not on this branch. The 40+ use cases on one page are unreadable. | Redrawn as an overview plus 6 module pages that match the route role guards. |
| 4.5 Activity | It includes the walk-in path and "staff submits official planting report", and the permanent-sample steps. It spans several pages with notes. | Redrawn as 3 focused swimlane diagrams that follow the real status transitions (Pending → Reviewed → Approved → Released, and so on). |
| 4.6 ERD | It includes **Walk-in Acknowledgement, Verified Planting Cohort and Sample Monitoring Visit**, which are not collections on this branch. It is missing **Request Identification, Event Invitation and Verification Log**, which the text mentions. | Redrawn with the 16 real collections and correct foreign keys. |
| 4.7 RAD, 4.8 Gantt | These don't depend on the code, so they were kept. The Gantt chart still says "confirm actual milestone weeks". | Not changed. Confirm the dates. |

> **Decision for the group:** Chapter 1 (1.2 Purpose and 1.4 Scope) still says *"Survival monitoring is done by MENRO Staff only… permanent sample of planted trees with registered Tree IDs"* and *"staff encode walk-in requests"*. The current system doesn't work that way. Before the defense, either (a) revise Chapter 1 to match the system, as the new diagrams do, or (b) merge the per-tree and walk-in branches (`menrobackend-phase3-per-tree-visits` and others) and update the diagrams. Chapter 7 lists permanent-sample monitoring as a recommendation, which is consistent with option (a).

## Status of the fixes in the full paper
All the issues below are now fixed in `paper/`:
- Chapter 1 now matches the system. Monitoring is submitted by participants, reviewed by Staff and approved by the Admin. The walk-in requests are gone. Guest planters are mentioned. Per-tree permanent-sample monitoring is stated as a limitation and listed as a recommendation.
- The duplicate Section 2.5 was removed. Section 2.2 no longer mentions staff-assisted requests.
- Every citation was checked and renumbered in IEEE order (31 references). Wrong citations in Chapters 1 and 3 were replaced, including the Data Privacy Act, the ISO standard, Firebase, Leaflet and OSM. Londe and Matlaga, which were listed but never cited, are now cited in Section 2.4. Citation [27] was removed. Sources were added for React, Node.js, Express, Git and the diagram definitions.
- Chapter 3 tables were rebuilt with the actual stack, and the jumbled user-spec and service tables were reconstructed. "Google Maps" is gone.
- "Juban" became Bulan, "Lacosta" became Lascota, the Likert ranges no longer overlap, the evaluation instrument is ISO 25010 only, the budget total was added, and the GPS tolerance is 20 m.
- An Executive Summary and Keywords were added.

**Screenshots (Chapter 5, Figs. 5.1–5.17)** were captured on 2026-11-29 from the running system: local backend and frontend on the Firebase emulator, with fictional demo accounts and data. Nothing touched the production database. The workflows were driven through the real UI and API: request wizard → staff review → admin approval → planting report verification → monitoring review and approval.
- `screenshots/raw/`: the individual screen captures.
- `paper/figures/screens/`: the combined figures used in the paper.
- `screenshots/`: the capture tools, in case you need to retake a screen. Start the emulators, the backend (`source screenshots/env.sh`) and the frontend, run `node screenshots/seedDemo.js`, then run `node screenshots/shoot.mjs <role> <path> <file.png>`. All demo accounts use the password `Demo-Only!2026`.
- The OpenStreetMap tile server was unreachable from this network, so the evidence-map tiles in the screenshots come from MapTiler (also OpenStreetMap data). The live app is unchanged.

**Still needed from you** (search the PDF for `[TO FILL`):
- survey results and respondents for Chapters 6 and 7 and the Executive Summary
- hosting costs
- turnover details
- the full Bongat citation (volume, pages, year)
- the appendix documents

## Original list of inconsistencies (now fixed)
1. **Likert scale ranges** (Table 4.5) overlap and are not consistent (3.21–4.20 and 2.41–3.20 against 1.81–2.60). The new chapters use equal intervals: 4.21–5.00, 3.41–4.20, 2.61–3.40, 1.81–2.60, 1.00–1.80.
2. **Evaluation instrument:** Section 4.9.2 mixes ISO/IEC 25010 and the USE questionnaire (usefulness, satisfaction, ease of use). Objective 4 names ISO 25010 (Functional Suitability, Usability, Performance Efficiency, Security), so the new chapters use that. Pick one and make the appendix questionnaire match.
3. **"MENRO Juban"** appears in 4.2.1 and 4.2.2. It should be **MENRO Bulan**.
4. **Section 2.5 is duplicated** (2.5 and 2.5.3 are identical paragraphs and both cite Lagman et al. with different reference numbers, [16] and [20]).
5. **Reference numbering:** in-text citations don't match the list. For example, Chapter 3 cites [13] and [14] for geo-tagging, but those entries are survival studies. Citation [27] in 4.3 doesn't exist in the list. Reference [15] is truncated.
6. **Table 3.2 and Chapter 3:** these say React 19.1 / Firebase v11.3 / Chart.js / Google Maps API. The project actually uses React 19.2, the Firebase JS SDK 12.x and Admin SDK 14.5, Express 5 and Recharts (Chart.js isn't in `package.json`), and Leaflet with MapTiler/OSM. Section 3.2 says the specs were benchmarked against "Google Maps API".
7. **Section 4.7:** the paper spells the name "Lacosta" but the title page says "Lascota". The new Chapter 4 uses Lascota.
8. **Budget:** Table 4.4 has a typo ("Php 1, 300,00"), and its totals don't state a grand total. The new chapter computes Php 12,368.53. Confirm the hosting costs.
9. **Non-functional table:** the old text says a 5–20 m GPS tolerance. The code uses **20 m** (`GPS_TOLERANCE_METERS = 20`), plus the Bulan and site-boundary geofence.
10. **Template sections still empty** in your version: Executive Summary and Keywords. The template also expects a Class Diagram. An ERD is used instead because the backend is service-based, not class-based. Mention this if a panelist asks.

## Facts used from the code (for answering panel questions)
- Roles: `admin`, `staff`, `participant`, plus token-based guest planters (`/api/guest-events`).
- Request statuses: Pending → (ReturnedForRevision ↔ resubmit) → Reviewed (needs the participant to confirm any coordinated schedule) → Approved / Rejected → Released. Late-release rescheduling applies only to approved, unreleased requests.
- Planting evidence checks: EXIF GPS required (client coordinates are never accepted as a substitute), within 20 m and inside the site and Bulan boundary, capture time within 1 day of the planting date and not in the future, SHA-256 duplicate detection, and image format and dimension checks. The secure camera uses one-time capture sessions with a nonce and an expiry.
- Monitoring: a 2-year lifecycle. The first official visit comes about 35 days after the first observation, then monthly. Survival rate = (healthy + damaged) / quantity planted × 100. The Staff review → Admin approve/reject.
- Reports: seedling-distribution, planting-activity, tree-monitoring, participant, event-participation, monthly and annual (PDF).
- Tests: 693 backend tests, all passing (`npm test`, run 2026-11-29).
