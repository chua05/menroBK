import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from drawio import Page, write, EDGE, STRAIGHT

OUT = sys.argv[1]

# ---------------------------------------------------------------- styles
BOX = "rounded=1;arcSize=6;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#333333;fontSize=11;align=center;"
LAYER = "rounded=1;arcSize=4;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#333333;fontSize=11;align=left;verticalAlign=top;spacingLeft=10;spacingTop=6;"
GROUP = "rounded=1;arcSize=2;whiteSpace=wrap;html=1;verticalAlign=top;fontStyle=1;fontSize=13;spacingTop=6;"
ACTOR = "shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0;fillColor=#dae8fc;strokeColor=#333333;fontSize=11;fontStyle=1;"
BIDIR = STRAIGHT + "startArrow=block;startFill=1;"


def fixed(ex, ey, nx, ny):
    return (f"exitX={ex};exitY={ey};exitDx=0;exitDy=0;entryX={nx};entryY={ny};entryDx=0;entryDy=0;")


# ================================================================ architecture
a = Page("System Architecture", 1720, 780)
users = a.v("USERS", 30, 40, 190, 520, GROUP + "fillColor=#f5f5f5;strokeColor=#666666;")
for i, name in enumerate(["MENRO Administrator", "MENRO Staff", "Participant", "Guest Planter<br>(attendance only)"]):
    a.v(name, 110, 85 + i * 115, 30, 55, ACTOR)
dev = a.v("<b>END-USER DEVICES</b><br>Desktop or mobile web browser<br>(device camera and GPS)", 290, 97, 200, 110, BOX)
sat = a.v("<b>GPS SATELLITES</b>", 300, 330, 180, 60, "ellipse;whiteSpace=wrap;html=1;fillColor=#f5f5f5;strokeColor=#333333;fontSize=11;")
net = a.v("<b>INTERNET</b><br>(HTTPS)", 545, 102, 170, 100, "ellipse;shape=cloud;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#333333;fontSize=11;")
a.v("CLOUD INFRASTRUCTURE", 750, 40, 660, 710, GROUP + "fillColor=#dae8fc;strokeColor=#6c8ebf;")
pres = a.v("<b>PRESENTATION LAYER</b> &nbsp;—&nbsp; Vercel (frontend hosting)<br><br>"
           "• React 19 + Vite single-page application, Tailwind CSS<br>"
           "• React Router pages per role (Administrator, Staff, Participant)<br>&nbsp;&nbsp;and a guest attendance page<br>"
           "• Leaflet / React-Leaflet maps, Recharts dashboards<br>"
           "• Firebase Web SDK for sign-in; installable Progressive Web App",
           790, 90, 590, 125, LAYER)
app = a.v("<b>APPLICATION LAYER</b> &nbsp;—&nbsp; Render (backend hosting)<br><br>"
          "• Node.js + Express 5 REST API (/api/...)<br>"
          "• Security: Helmet, CORS, rate limiting, Firebase ID-token verification, role authorization<br>"
          "• Services: seedling requests, inventory, distribution, planting sites, events,<br>&nbsp;&nbsp;planting reports, survival monitoring, historical records, analytics, PDF reports, notifications<br>"
          "• Evidence checks: EXIF GPS and timestamp, Bulan boundary and site coverage-radius geofence,<br>&nbsp;&nbsp;image validation, SHA-256 duplicate detection, secure camera sessions<br>"
          "• Background workers: monitoring-due and event reminders",
          790, 270, 590, 150, LAYER)
a.v("DATA LAYER &nbsp;—&nbsp; Google Firebase (accessed through the Firebase Admin SDK)", 790, 500, 590, 225,
    GROUP + "fillColor=#fff2cc;strokeColor=#d6b656;fontSize=11;verticalAlign=bottom;spacingBottom=6;")
auth = a.v("<b>Firebase Authentication</b><br><br>E-mail/password and Google accounts, ID tokens", 805, 515, 180, 160, BOX)
fs = a.v("<b>Cloud Firestore</b><br><br>Users, inventory, requests, distributions, sites, events, attendance, planting reports, monitoring and historical records, logs, notifications", 995, 515, 180, 160, BOX)
st = a.v("<b>Cloud Storage</b><br><br>Private planting and monitoring photo evidence, request letters, attendance sheets, historical documents", 1185, 515, 180, 160, BOX)
a.v("EXTERNAL SERVICES", 1450, 40, 240, 710, GROUP + "fillColor=#f5f5f5;strokeColor=#666666;")
tiles = a.v("<b>MapTiler / OpenStreetMap</b><br>map tiles", 1475, 95, 190, 60, BOX)
google = a.v("<b>Google Sign-In</b><br>account provider", 1475, 170, 190, 60, BOX)
resend = a.v("<b>Resend</b><br>e-mail delivery API", 1475, 325, 190, 60, BOX)

a.e(users, dev, "", STRAIGHT + fixed(1, 0.215, 0, 0.5))
a.e(sat, dev, "GPS location fix", STRAIGHT + "dashed=1;")
a.e(dev, net, "", BIDIR)
a.e(net, pres, "HTTPS", BIDIR + fixed(1, 0.5, 0, 0.5))
a.e(pres, app, "REST API (JSON) with Firebase ID token", BIDIR + fixed(0.5, 1, 0.5, 0))
a.e(pres, tiles, "tiles", BIDIR + fixed(1, 0.28, 0, 0.5))
a.e(pres, google, "sign-in", BIDIR + fixed(1, 0.88, 0, 0.5))
a.e(app, resend, "verification e-mail", STRAIGHT + fixed(1, 0.5, 0, 0.5))
a.e(pres, auth, "sign-in, ID token", EDGE + "startArrow=block;startFill=1;", points=[(772, 196), (772, 595)],
    extra=fixed(0, 0.85, 0, 0.5))
a.e(app, auth, "", BIDIR + fixed(0.18, 1, 0.5, 0))
a.e(app, fs, "", BIDIR + fixed(0.5, 1, 0.5, 0))
a.e(app, st, "", BIDIR + fixed(0.82, 1, 0.5, 0))
write(os.path.join(OUT, "01-system-architecture.drawio"), [a])

# ================================================================ DFD level 0
PROC = "rounded=1;arcSize=8;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;fontSize=12;"
ENT = "rounded=0;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;fontStyle=1;fontSize=12;"
EXT = "rounded=0;whiteSpace=wrap;html=1;fillColor=#e1d5e7;strokeColor=#9673a6;fontStyle=1;fontSize=11;"
STORE = "shape=partialRectangle;right=0;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;align=left;spacingLeft=6;fontSize=11;"

d0 = Page("DFD Level 0", 1260, 960)
PX, PY, PW, PH = 480, 250, 300, 420
p = d0.v("<b style=\"font-size:16px\">0</b><br><br><b>Web-Based Geo-Tagged<br>Reforestation Monitoring<br>System</b>", PX, PY, PW, PH, PROC + "fontSize=14;")


def side(page, ent, ey, eh, proc, py, ph, left, lab_in, lab_out, gap=40):
    c = ey + eh / 2
    yi, yo = c - gap, c + gap
    if left:
        page.e(ent, proc, lab_in, STRAIGHT + fixed(1, (yi - ey) / eh, 0, (yi - py) / ph))
        page.e(proc, ent, lab_out, STRAIGHT + fixed(0, (yo - py) / ph, 1, (yo - ey) / eh))
    else:
        page.e(ent, proc, lab_in, STRAIGHT + fixed(0, (yi - ey) / eh, 1, (yi - py) / ph))
        page.e(proc, ent, lab_out, STRAIGHT + fixed(1, (yo - py) / ph, 0, (yo - ey) / eh))


ents = [
    ("Participant<br><span style=\"font-weight:normal\">(resident, barangay, school, organization)</span>", True, 275,
     "Registration and profile details,<br>seedling requests with ID details<br>and letters, planting reports,<br>attendance sheets",
     "Request status and schedules,<br>report decisions, monitoring<br>results, guest invitation link,<br>notifications"),
    ("Guest Planter<br><span style=\"font-weight:normal\">(registers attendance through an invitation link)</span>", True, 475,
     "Personal information for<br>attendance (full name,<br>contact number, address)",
     "Event details,<br>attendance confirmation"),
    ("MENRO Staff", False, 275,
     "Inventory, walk-in requests, sites<br>and events, request reviews and<br>releases, report reviews, official<br>reports, monitoring observations",
     "Work queues, verification logs,<br>analytics dashboard, PDF reports,<br>notifications"),
    ("MENRO Administrator", False, 475,
     "Request, report and monitoring<br>decisions, historical planting<br>records, user roles and status",
     "Reviewed requests and protected IDs,<br>analytics dashboard, PDF reports,<br>registered users"),
]
for name, left, ey, lin, lout in ents:
    x = 40 if left else 1030
    eid = d0.v(name, x, ey, 190, 170, ENT)
    side(d0, eid, ey, 170, p, PY, PH, left, lin, lout)

fa = d0.v("Firebase Authentication<br><span style=\"font-weight:normal\">(e-mail and Google sign-in)</span>", 530, 40, 200, 80, EXT)
d0.e(p, fa, "Sign-in credentials,<br>ID-token checks", STRAIGHT + fixed((580 - PX) / PW, 0, 0.25, 1))
d0.e(fa, p, "Verified<br>identity", STRAIGHT + fixed(0.75, 1, (680 - PX) / PW, 0))
rs = d0.v("Resend E-mail Service", 440, 820, 180, 80, EXT)
d0.e(p, rs, "Verification<br>e-mail", STRAIGHT + fixed((530 - PX) / PW, 1, (530 - 440) / 180, 0))
mt = d0.v("Map Tile Service<br><span style=\"font-weight:normal\">(MapTiler / OpenStreetMap)</span>", 660, 820, 200, 80, EXT)
d0.e(p, mt, "Map tile<br>requests", STRAIGHT + fixed((700 - PX) / PW, 1, 0.2, 0))
d0.e(mt, p, "Map<br>tiles", STRAIGHT + fixed(0.45, 0, (750 - PX) / PW, 1))
write(os.path.join(OUT, "02-dfd-level-0.drawio"), [d0])

# ================================================================ DFD level 1
# Replaced: the paper's own DFD Level 1 (03-dfd-level-1.drawio) is used as-is.
import sys as _s; print("ok"); _s.exit(0)
P_ = "Participant"; G_ = "Guest Planter"; S_ = "MENRO Staff"; A_ = "MENRO Administrator"; SA = "MENRO Staff / Administrator"
D = {
    1: "Users", 2: "Seedling Inventory", 3: "Seedling Requests", 4: "Request Documents (letters, protected IDs)",
    5: "Distributions", 6: "Planting Sites", 7: "Planting Events and Participants",
    8: "Planting Reports and Contributions", 9: "Evidence Files and Image Hashes", 10: "Verification Logs",
    11: "Monitoring Records", 12: "Generated Reports", 13: "Notifications",
}
rows = [
    ("1.0", "Manage Accounts and Authentication",
     [(P_, "registration, profile details", "verification status, profile"),
      (A_, "role and account status changes", "registered user list"),
      ("Firebase Authentication", "verified identity", "ID-token check"),
      ("Resend E-mail Service", None, "verification e-mail")],
     [(1, "account, role, status", "user profile and role")]),
    ("2.0", "Manage Seedling Inventory",
     [(S_, "species, stock additions, updates", "inventory list, stock levels"),
      (P_, None, "available seedlings")],
     [(2, "inventory record, stock", "current, reserved, available quantity")]),
    ("3.0", "Process Seedling Requests",
     [(P_, "request, letter, valid ID, confirmation", "request status, proposed schedule"),
      (S_, "review, return, proposed schedule", "pending requests"),
      (A_, "approval or rejection", "reviewed request, protected ID")],
     [(2, "reserved quantity", "available stock"),
      (3, "request and status", "request details"),
      (4, "letter file, encrypted ID", "request documents"),
      (6, "approved proposed site", "site and barangay"),
      (7, "request-linked event, invitation", None)]),
    ("4.0", "Release Seedlings",
     [(S_, "release quantities, late-release decision", "approved requests, release record"),
      (P_, "rescheduling proposal", "release confirmation")],
     [(3, "Released status", "approved request"),
      (2, "deducted stock", "reserved stock"),
      (5, "distribution record", "distribution history")]),
    ("5.0", "Manage Planting Sites and Events",
     [(SA, "site boundaries, events, completion", "event calendar, participant list"),
      (P_, "event join", "event calendar, invitation link"),
      (G_, "join details", "event details, guest session")],
     [(6, "site, boundary, coverage radius", "site geometry"),
      (7, "event, participant, invitation", "event schedule")]),
    ("6.0", "Verify Planting Reports",
     [(P_, "planting report, geo-tagged photos", "verification result, reason"),
      (G_, "contribution photo evidence", "submission status"),
      (SA, "accept or reject decision", "submissions, flags, evidence map")],
     [(7, None, "event and seedling allocation"),
      (6, None, "site boundary"),
      (8, "report, contributions, status", "report details"),
      (9, "photo file, SHA-256 hash", "existing hashes"),
      (10, "automated checks, decisions", "verification history")]),
    ("7.0", "Monitor Tree Survival",
     [(P_, "observation counts, geo-tagged photo", "due dates, return reason"),
      (S_, "review or return", "observations for review"),
      (A_, "approve or reject", "staff-reviewed observations")],
     [(8, None, "completed report, planted quantity"),
      (11, "observation, survival rate, next due date", "monitoring history"),
      (9, "monitoring photo, hash", "existing hashes")]),
    ("8.0", "Generate Analytics and Reports",
     [(SA, "filters, report type", "dashboard, map, PDF report")],
     [(5, None, "distribution data"),
      (8, None, "planting data"),
      (11, None, "survival data"),
      (12, "generated report file", "stored report")]),
    ("9.0", "Send Notifications",
     [("Participant / Staff / Administrator", "mark as read", "notifications")],
     [(3, None, "request status changes"),
      (7, None, "upcoming events"),
      (11, None, "monitoring due dates"),
      (13, "notification", "unread notifications")]),
]

pages = []
d1 = Page("DFD Level 1 (1.0-5.0)", 1500, 3000)
EX, EW, EH = 40, 220, 60
PXX, PWW = 600, 240
SX, SW, SH = 1180, 280, 46
SLOT = 92
y = 40
for ri, (num, name, lefts, rights) in enumerate(rows):
    if ri == 5:
        d1.height = int(y + 20); pages.append(d1)
        d1 = Page("DFD Level 1 (6.0-9.0)", 1500, 3000); y = 40
    n = max(len(lefts), len(rights))
    rowh = n * SLOT + 30
    py, ph = y + 15, rowh - 30
    proc = d1.v(f"<b>{num}</b><hr style=\"border-color:#82b366\">{name}", PXX, py, PWW, ph, PROC + "fontSize=13;")
    off_l = (n - len(lefts)) * SLOT / 2
    for k, (ename, lin, lout) in enumerate(lefts):
        ey = y + 15 + off_l + k * SLOT + (SLOT - EH) / 2
        style = EXT if ename.startswith(("Firebase", "Resend")) else ENT
        eid = d1.v(ename, EX, ey, EW, EH, style)
        c = ey + EH / 2
        if lin and lout:
            for lab, yy, inbound in ((lin, c - 15, True), (lout, c + 15, False)):
                if inbound:
                    d1.e(eid, proc, lab, STRAIGHT + fixed(1, (yy - ey) / EH, 0, (yy - py) / ph))
                else:
                    d1.e(proc, eid, lab, STRAIGHT + fixed(0, (yy - py) / ph, 1, (yy - ey) / EH))
        elif lin:
            d1.e(eid, proc, lin, STRAIGHT + fixed(1, 0.5, 0, (c - py) / ph))
        else:
            d1.e(proc, eid, lout, STRAIGHT + fixed(0, (c - py) / ph, 1, 0.5))
    off_r = (n - len(rights)) * SLOT / 2
    for k, (sn, wlab, rlab) in enumerate(rights):
        sy = y + 15 + off_r + k * SLOT + (SLOT - SH) / 2
        sid = d1.v(f"<b>D{sn}</b>&nbsp;&nbsp;│&nbsp;&nbsp;{D[sn]}", SX, sy, SW, SH, STORE)
        c = sy + SH / 2
        if wlab and rlab:
            d1.e(proc, sid, wlab, STRAIGHT + fixed(1, (c - 13 - py) / ph, 0, (c - 13 - sy) / SH))
            d1.e(sid, proc, rlab, STRAIGHT + fixed(0, (c + 13 - sy) / SH, 1, (c + 13 - py) / ph))
        elif wlab:
            d1.e(proc, sid, wlab, STRAIGHT + fixed(1, (c - py) / ph, 0, 0.5))
        else:
            d1.e(sid, proc, rlab, STRAIGHT + fixed(0, 0.5, 1, (c - py) / ph))
    d1.v("", 20, y + rowh, 1460, 1, "line;strokeWidth=1;dashed=1;strokeColor=#bbbbbb;html=1;")
    y += rowh + 10
d1.v("<b>Notation (Gane and Sarson):</b> rounded green box = process; blue box = external entity; purple box = external service; "
     "open-ended yellow box = data store (D1–D13). Entities and data stores are repeated on each process row so that no data flows cross; "
     "processes share data only through the data stores.", 40, y + 10, 1420, 40,
     "text;html=1;whiteSpace=wrap;fontSize=11;align=left;verticalAlign=top;")
d1.height = int(y + 80)
pages.append(d1)
write(os.path.join(OUT, "03-dfd-level-1.drawio"), pages)
print("ok")
