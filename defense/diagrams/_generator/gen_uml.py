import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from drawio import Page, write, EDGE, STRAIGHT

OUT = sys.argv[1]
SYSTEM = "Web-Based Geo-Tagged Reforestation Monitoring System"


def fx(ex, ey, nx, ny):
    return f"exitX={ex};exitY={ey};exitDx=0;exitDy=0;entryX={nx};entryY={ny};entryDx=0;entryDy=0;"


# =============================================================== USE CASE (one complete diagram)
ACTOR = "shape=umlActor;verticalLabelPosition=bottom;verticalAlign=top;html=1;outlineConnect=0;fillColor=#ffffff;strokeColor=#000000;fontStyle=1;fontSize=14;"
UC = "ellipse;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#000000;fontSize=13;"
ASSOC = "endArrow=none;html=1;rounded=0;strokeColor=#000000;"
DEP = "endArrow=open;endFill=0;dashed=1;html=1;fontSize=12;labelBackgroundColor=#ffffff;strokeColor=#000000;edgeStyle=none;"
GEN = "endArrow=block;endFill=0;endSize=14;html=1;rounded=0;strokeColor=#000000;edgeStyle=orthogonalEdgeStyle;"

uc = Page("Use Case Diagram", 1120, 2300)
ORTHO = "edgeStyle=orthogonalEdgeStyle;rounded=0;jumpStyle=arc;jumpSize=10;"
BX, BY = 300, 110
C1X, C1W, C2X, C2W = 330, 290, 720, 290       # base use cases | included / extending use cases
ROWH, UH, GAP, TOPY, BODY = 56, 46, 26, 150, 300
BW = C2X + C2W + 30 - BX
ids = {}


def U(key, label, x, y, w):
    ids[key] = uc.v(label, x, y, w, UH, UC)


# shared use cases of every account holder (top row), reached over the top of the boundary
shared = [("sign", "Sign In"), ("reset", "Reset Password"), ("prof", "Manage Profile"), ("notif", "View Notifications")]
SW = 160
SX = {}
for i, (k, lab) in enumerate(shared):
    SX[k] = C1X + i * ((BX + BW - 30 - C1X - SW) / 3)
    U(k, lab, SX[k], TOPY, SW)
U("goo", "Sign In with Google Account", C1X, TOPY + 70, 230)

KIDS = {  # base -> [(key, label, kind)]
    "reg": [("ver", "Verify E-mail Address", "inc")],
    "sub": [("docs", "Enter Valid ID Details", "inc"), ("site", "Select or Propose Planting Site", "inc"),
            ("letter", "Upload Request Letter (Group Request)", "ext")],
    "myreq": [("resub", "Resubmit Returned Request", "ext"), ("conf", "Confirm Coordinated Schedule", "ext"),
              ("late", "Propose New Release Date", "ext")],
    "prep": [("cam", "Capture Photo with Secure Camera", "ext"), ("val", "Validate Photo Evidence", "inc"),
             ("asheet", "Attach Attendance Sheet", "ext")],
    "att": [("pinfo", "Provide Personal Information", "inc")],
    "rev": [("ret", "Return Request for Revision", "ext"), ("coord", "Propose Coordinated Schedule", "ext")],
    "rel": [("dist", "Record Distribution and Deduct Stock", "inc"), ("lres", "Handle Late-Release Rescheduling", "ext")],
    "frep": [("logs", "View Verification Log and Evidence Map", "inc"), ("rret", "Return Report for Correction", "ext")],
    "smon": [("mval", "Validate Monitoring Photo", "inc"), ("rate", "Compute Survival Rate and Condition", "inc")],
    "rmon": [("mret", "Return Observation for Rechecking", "ext")],
    "ev": [("bnd", "Define Site Location and Coverage Radius", "inc")],
    "ana": [("filt", "Filter by Period, Barangay, Species or Site", "ext")],
    "pdf": [("type", "Select Report Type and Date Range", "inc")],
    "app": [("mkev", "Create Request-Linked Planting Event", "inc"), ("pid", "View Protected Identification", "ext")],
    "arep": [("rej", "Reject Report with Reason", "ext")],
    "hrec": [("hdoc", "Upload Supporting Documents", "ext")],
}
BANDS = [  # (band, [(key, label)])
    ("P", [("reg", "Register Account"), ("sub", "Submit Seedling Request"), ("myreq", "Track My Seedling Requests"),
           ("cal", "View Event Calendar and Join Event"), ("share", "Share Guest Invitation Link"),
           ("prep", "Submit Planting Report"), ("fin", "Finalize Planting Report"),
           ("pmon", "View Survival Monitoring Results")]),
    ("G", [("att", "Register Event Attendance")]),
    ("S", [("inv", "Manage Seedling Inventory"), ("walk", "Encode Walk-In Seedling Request"),
           ("rev", "Review Seedling Request"), ("rel", "Release Seedlings"),
           ("frep", "Review and Forward Planting Report"), ("ofr", "Submit Official Planting Report"),
           ("smon", "Record Survival Monitoring Observation"), ("rmon", "Review Monitoring Observation")]),
    ("SA", [("ev", "Manage Planting Sites and Events"), ("parts", "View Event Participants and Attendance"),
            ("hview", "View Historical Planting Records"), ("ana", "View Analytics Dashboard and Map"),
            ("pdf", "Generate PDF Reports"), ("users", "View Registered Users")]),
    ("A", [("app", "Approve or Reject Seedling Request"), ("arep", "Approve or Reject Planting Report"),
           ("amon", "Approve or Reject Monitoring Observation"), ("hrec", "Manage Historical Planting Records"),
           ("roles", "Manage User Roles and Account Status")]),
]
y = BODY
span, members = {}, {}
for band, bases in BANDS:
    start = y
    members[band] = [k for k, _ in bases]
    for k, lab in bases:
        kids = KIDS.get(k, [])
        rows = max(1, len(kids))
        U(k, lab, C1X, y + (rows - 1) * ROWH / 2, C1W)
        for j, (ck, clab, kind) in enumerate(kids):
            U(ck, clab, C2X, y + j * ROWH, C2W)
            if kind == "inc":
                uc.e(ids[k], ids[ck], "«include»", DEP)
            else:
                uc.e(ids[ck], ids[k], "«extend»", DEP)
        y += rows * ROWH
    span[band] = (start, y - ROWH + UH)
    y += GAP
BH = y - BY + 10


def mid(*bands):
    return (span[bands[0]][0] + span[bands[-1]][1]) / 2


uc.v(f"<b>{SYSTEM}</b>", BX, BY, BW, BH, "rounded=0;whiteSpace=wrap;html=1;verticalAlign=bottom;align=center;spacingBottom=10;fillColor=none;strokeColor=#000000;fontSize=15;")
AH = 74
PA = uc.v("Participant", 120, mid("P") - AH / 2, 40, AH, ACTOR)
GU = uc.v("Guest Planter", 120, mid("G") - AH / 2, 40, AH, ACTOR)
ST = uc.v("MENRO Staff", 120, (span["S"][0] + span["SA"][0]) / 2 + 40 - AH / 2, 40, AH, ACTOR)
AD = uc.v("MENRO<br>Administrator", 120, (span["SA"][1] + span["A"][1]) / 2 - AH / 2, 40, AH, ACTOR)
TO_LEFT = ASSOC + "entryX=0;entryY=0.5;entryDx=0;entryDy=0;"
for band, actors in [("P", [PA]), ("G", [GU]), ("S", [ST]), ("SA", [ST, AD]), ("A", [AD])]:
    for k in members[band]:
        for a in actors:
            uc.e(a, ids[k], "", TO_LEFT)
uc.e(ids["goo"], ids["sign"], "«extend»", DEP)
# lanes to the shared use cases: the higher the actor, the inner its lane
for a, lane, top, ex in [(PA, 80, 80, 0.3), (ST, 60, 60, 0.5), (AD, 40, 40, 0.7)]:
    ay = {PA: mid("P"), ST: (span["S"][0] + span["SA"][0]) / 2 + 40, AD: (span["SA"][1] + span["A"][1]) / 2}[a]
    for k, _ in shared:
        # each actor enters the top of the ellipse at its own point
        uc.e(a, ids[k], "", ASSOC + ORTHO + fx(0, 0.3, ex, 0), points=[(lane, ay - AH / 2 + 0.3 * AH), (lane, top), (SX[k] + ex * SW, top)])
uc.v("<b>Notes:</b> Sign In, Reset Password, Manage Profile and View Notifications are used by the Participant, MENRO Staff and "
     "MENRO Administrator. Personal information of a guest is the full name, contact number and address. The Guest Planter has no "
     "account and only registers attendance for an event through the invitation link. Report types: seedling distribution, planting "
     "activity, tree monitoring, participant, monthly and annual. Permanent-sample monitoring (verified planting cohorts, sampling "
     "plans and sample-tree visits) is built but switched off by default, so it is not shown.",
     BX + 10, BY + BH + 10, BW, 80, "text;html=1;whiteSpace=wrap;fontSize=12;align=left;verticalAlign=top;")
uc.height = BY + BH + 100
write(os.path.join(OUT, "04-use-case.drawio"), [uc])

# =============================================================== ACTIVITY (one complete diagram)
LW, ROW, HEAD = 262, 72, 40
ACT = "rounded=1;arcSize=20;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#000000;fontSize=15;"
DEC = "rhombus;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#000000;fontSize=13;"
START = "ellipse;html=1;fillColor=#000000;strokeColor=#000000;"
END = "ellipse;html=1;shape=endState;fillColor=#000000;strokeColor=#000000;"
SIDES = {"b": (0.5, 1), "t": (0.5, 0), "l": (0, 0.5), "r": (1, 0.5)}


class Activity:
    def __init__(self, name, lanes, rows):
        self.h = HEAD + 30 + rows * ROW + 10
        self.pg = Page(name, 40 + len(lanes) * LW + 40, self.h + 40)
        for i, l in enumerate(lanes):
            x = 20 + i * LW
            self.pg.v(f"<b>{l}</b>", x, 20, LW, HEAD, "rounded=0;whiteSpace=wrap;html=1;fillColor=#ffffff;strokeColor=#000000;fontSize=17;")
            self.pg.v("", x, 20 + HEAD, LW, self.h - HEAD, "rounded=0;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#000000;")
        self.n = {}

    def cx(self, lane):
        return 20 + lane * LW + LW / 2

    def cy(self, row):
        return 20 + HEAD + 36 + row * ROW

    def node(self, key, lane, row, kind, label=""):
        cx, cy = self.cx(lane), self.cy(row)
        if kind == "start":
            self.n[key] = self.pg.v("", cx - 14, cy - 14, 28, 28, START)
        elif kind == "end":
            self.n[key] = self.pg.v("", cx - 15, cy - 15, 30, 30, END)
        elif kind == "dec":
            self.n[key] = self.pg.v(label, cx - 82, cy - 31, 164, 62, DEC)
        else:
            self.n[key] = self.pg.v(label, cx - 120, cy - 29, 240, 58, ACT)

    def edge(self, a, b, ex="b", en="t", label="", pts=None):
        (x1, y1), (x2, y2) = SIDES[ex], SIDES[en]
        self.pg.e(self.n[a], self.n[b], label, EDGE + "strokeColor=#000000;fontSize=13;" + fx(x1, y1, x2, y2), points=pts)


G_, P_, Y_, S_, A_ = 0, 1, 2, 3, 4
ac = Activity("Activity Diagram", ["Guest Planter", "Participant", "System", "MENRO Staff", "MENRO Administrator"], 40)
cx, cy = ac.cx, ac.cy
nodes = [
    ("s", P_, 0, "start", ""),
    ("a1", P_, 1, "act", "Fill out seedling request: species, quantity, site, schedule, valid ID (letter for groups)"),
    ("a2", Y_, 2, "act", "Validate details, site in event barangay and available stock"),
    ("d3", Y_, 3, "dec", "Valid?"),
    ("a4", Y_, 4, "act", "Save request as Pending; notify MENRO Staff"),
    ("a5", S_, 5, "act", "Review request details and documents"),
    ("d6", S_, 6, "dec", "Acceptable?"),
    ("a6n", P_, 6, "act", "Revise and resubmit returned request"),
    ("d7", S_, 7, "dec", "Schedule change needed?"),
    ("a8", S_, 8, "act", "Propose coordinated release and planting schedule"),
    ("a8p", P_, 8, "act", "Confirm coordinated schedule"),
    ("a9", S_, 9, "act", "Mark request as Reviewed"),
    ("a10", A_, 10, "act", "Evaluate reviewed request (protected ID viewable)"),
    ("d11", A_, 11, "dec", "Approve?"),
    ("a11n", A_, 12, "act", "Reject request; participant is notified"),
    ("e11", A_, 13, "end", ""),
    ("a12", Y_, 12, "act", "Recheck stock; set Approved; register site; create planting event and guest invitation link"),
    ("d13", S_, 13, "dec", "Seedlings ready on schedule?"),
    ("a14", S_, 14, "act", "Record late-release conflict"),
    ("a14p", P_, 14, "act", "Propose new release date"),
    ("a15", S_, 15, "act", "Approve rescheduled release"),
    ("a16", S_, 16, "act", "Release seedlings with exact quantities"),
    ("a16y", Y_, 16, "act", "Record distribution, deduct stock, set status Released"),
    ("a17", P_, 17, "act", "Share invitation link with volunteers and conduct planting event"),
    ("g1", G_, 18, "act", "Open invitation link; register attendance with full name, contact number and address"),
    ("g1y", Y_, 18, "act", "Record guest attendance for the event"),
    ("b1", P_, 19, "act", "Capture photo with secure camera or select original geo-tagged photo"),
    ("b2", P_, 20, "act", "Submit planting report per species: quantity planted, photo, optional attendance sheet"),
    ("b3", Y_, 21, "act", "Extract metadata; check format, GPS inside Bulan, future time and duplicate hash"),
    ("d22", Y_, 22, "dec", "Evidence accepted?"),
    ("b22n", P_, 22, "act", "Replace photo evidence"),
    ("b4", Y_, 23, "act", "Flag photo outside site radius or off planting date; write verification log"),
    ("b7", P_, 24, "act", "Finalize planting report after all released seedlings are reported"),
    ("b5", S_, 25, "act", "Review report, photos, evidence map and verification log"),
    ("d26", S_, 26, "dec", "Acceptable?"),
    ("b26n", P_, 26, "act", "Correct report returned for correction"),
    ("d27", A_, 27, "dec", "Approve report?"),
    ("b27n", A_, 28, "act", "Reject report with reason; participant is notified"),
    ("e27", A_, 29, "end", ""),
    ("b8", Y_, 28, "act", "Mark report Completed; confirm planted quantity; open two-year monitoring"),
    ("c1", S_, 29, "act", "Inspect trees on site; record healthy, damaged and dead counts with geo-tagged photo"),
    ("c2", Y_, 30, "act", "Validate counts, date, photo GPS and duplicate; compute survival rate"),
    ("d31", Y_, 31, "dec", "Valid?"),
    ("c31n", S_, 31, "act", "Correct observation"),
    ("c3", Y_, 32, "act", "Save observation as Pending Review"),
    ("c4", S_, 33, "act", "Review observation and photo evidence"),
    ("d34", S_, 34, "dec", "Acceptable?"),
    ("d35", A_, 34, "dec", "Approve?"),
    ("c34n", S_, 35, "act", "Recheck and resubmit returned observation"),
    ("c36", Y_, 36, "act", "Update survival rate, condition and next due date; participant sees results"),
    ("c35n", A_, 37, "act", "Reject observation with reason"),
    ("d37", Y_, 37, "dec", "Two-year period ended?"),
    ("c38", Y_, 38, "act", "Mark monitoring as Completed"),
    ("e", Y_, 39, "end", ""),
]
for n in nodes:
    ac.node(*n)
E = ac.edge
E("s", "a1"); E("a1", "a2", "r", "t"); E("a2", "d3")
E("d3", "a1", "l", "b", "No – show errors", pts=[(cx(P_), cy(3))])
E("d3", "a4", label="Yes"); E("a4", "a5", "r", "t"); E("a5", "d6")
E("d6", "a6n", "l", "r", "No – returned")
E("a6n", "a5", "t", "l", "Resubmit", pts=[(cx(P_), cy(5))])
E("d6", "d7", label="Yes"); E("d7", "a8", label="Yes")
E("d7", "a9", "r", "r", "No", pts=[(cx(S_) + 126, cy(7)), (cx(S_) + 126, cy(9))])
E("a8", "a8p", "l", "r"); E("a8p", "a9", "b", "l", pts=[(cx(P_), cy(9))])
E("a9", "a10", "b", "t", pts=[(cx(S_), cy(9) + 37), (cx(A_), cy(9) + 37)]); E("a10", "d11")
E("d11", "a11n", label="No"); E("a11n", "e11")
E("d11", "a12", "l", "t", "Yes", pts=[(cx(Y_), cy(11))])
E("a12", "d13", "b", "t", pts=[(cx(Y_), cy(12) + 36), (cx(S_), cy(12) + 36)])
E("d13", "a14", label="No"); E("a14", "a14p", "l", "r"); E("a14p", "a15", "b", "l", pts=[(cx(P_), cy(15))])
E("a15", "d13", "r", "r", pts=[(cx(S_) + 126, cy(15)), (cx(S_) + 126, cy(13))])
E("d13", "a16", "l", "t", "Yes", pts=[(cx(S_) - 126, cy(13)), (cx(S_) - 126, cy(15) + 37), (cx(S_), cy(15) + 37)])
E("a16", "a16y", "l", "r"); E("a16y", "a17", "b", "r", pts=[(cx(Y_), cy(17))])
E("a17", "g1", "l", "t", pts=[(cx(G_), cy(17))]); E("g1", "g1y", "r", "l")
E("g1y", "b1", "b", "r", pts=[(cx(Y_), cy(19))])
E("b1", "b2"); E("b2", "b3", "r", "t", pts=[(cx(Y_), cy(20))]); E("b3", "d22")
E("d22", "b22n", "l", "r", "No"); E("b22n", "b2", "l", "l", pts=[(cx(P_) - 127, cy(22)), (cx(P_) - 127, cy(20))])
E("d22", "b4", label="Yes"); E("b4", "b7", "b", "r", pts=[(cx(Y_), cy(24))])
E("b7", "b5", "b", "l", pts=[(cx(P_), cy(25))]); E("b5", "d26")
E("d26", "b26n", "l", "r", "No – returned")
E("b26n", "b3", "l", "l", "Resubmit", pts=[(cx(G_) + 60, cy(26)), (cx(G_) + 60, cy(21))])
E("d26", "d27", "r", "t", "Yes – forward", pts=[(cx(A_), cy(26))])
E("d27", "b27n", label="No"); E("b27n", "e27")
E("d27", "b8", "l", "t", "Yes", pts=[(cx(Y_), cy(27))])
E("b8", "c1", "r", "t", pts=[(cx(S_), cy(28))])
E("c1", "c2", "b", "r", pts=[(cx(S_), cy(30))]); E("c2", "d31")
E("d31", "c31n", "r", "l", "No"); E("c31n", "c1", "r", "r", pts=[(cx(S_) + 127, cy(31)), (cx(S_) + 127, cy(29))])
E("d31", "c3", label="Yes"); E("c3", "c4", "r", "t", pts=[(cx(S_), cy(32))]); E("c4", "d34")
E("d34", "c34n", label="No – returned"); E("c34n", "c4", "l", "l", "Resubmit", pts=[(cx(S_) - 127, cy(35)), (cx(S_) - 127, cy(33))])
E("d34", "d35", "r", "l", "Yes")
E("d35", "c36", "b", "r", "Yes", pts=[(cx(A_), cy(36))])
E("d35", "c35n", "r", "r", "No", pts=[(cx(A_) + 127, cy(34)), (cx(A_) + 127, cy(37))])
E("c35n", "d37", "l", "r"); E("c36", "d37")
E("d37", "c1", "l", "l", "No – next cycle", pts=[(cx(G_) - 60, cy(37)), (cx(G_) - 60, cy(29))])
E("d37", "c38", label="Yes"); E("c38", "e")
write(os.path.join(OUT, "05-activity-diagram.drawio"), [ac.pg])

# =============================================================== ERD
TBL = ("swimlane;fontStyle=1;horizontal=1;startSize=28;horizontalStack=0;resizeParent=1;"
       "resizeParentMax=0;resizeLast=0;collapsible=0;marginBottom=0;html=1;fontSize=12;")
ROWS = ("text;strokeColor=none;fillColor=none;align=left;verticalAlign=top;spacingLeft=6;spacingTop=2;overflow=hidden;"
        "rotatable=0;whiteSpace=wrap;html=1;fontSize=10;")
COLORS = {"user": "#e1d5e7", "req": "#dae8fc", "inv": "#fff2cc", "ev": "#d5e8d4", "rep": "#f8cecc", "mon": "#ffe6cc"}

er = Page("ERD", 1800, 1500)


def table(title, coll, x, y, fields, color, w=250):
    """Entity box: header, then one row per attribute with a key column (PK / FK) separated by a
    vertical divider; a horizontal divider closes the primary-key block."""
    import math
    KW, HEAD, RH = 40, 40, 18
    rows = []
    for f in fields:
        key, name = (f[:2], f[3:]) if f[:3] in ("PK ", "FK ") else ("", f)
        lines = max(1, math.ceil(len(name) * 5.2 / (w - KW - 12)))
        rows.append((key, name, RH + (lines - 1) * 13))
    h = HEAD + sum(r[2] for r in rows)
    t = er.v(f"{title}<br><span style=\"font-weight:normal;font-size:10px\">{coll}</span>", x, y, w, h,
             TBL.replace("startSize=28", f"startSize={HEAD}") + f"fillColor={color};strokeColor=#333333;")
    pk_last = max((i for i, r in enumerate(rows) if r[0] == "PK"), default=-1)
    yy = HEAD
    for i, (key, name, rh) in enumerate(rows):
        bottom = 1 if i == pk_last else 0
        cell = ("shape=partialRectangle;top=0;left=0;bottom={b};right={r};fillColor=none;strokeColor=#000000;"
                "html=1;whiteSpace=wrap;overflow=hidden;fontSize=10;verticalAlign=middle;")
        er.v(f"<b>{key}</b>" if key else "", 0, yy, KW, rh, cell.format(b=bottom, r=1) + "align=center;", parent=t)
        label = f"<b><u>{name}</u></b>" if key == "PK" else name
        er.v(label, KW, yy, w - KW, rh, cell.format(b=bottom, r=0) + "align=left;spacingLeft=6;", parent=t)
        yy += rh
    return t


def rel(a, b, s_card, t_card, label="", ex=None, en=None, pts=None):
    style = (f"edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;startArrow={s_card};endArrow={t_card};startFill=0;endFill=0;"
             "fontSize=9;labelBackgroundColor=#ffffff;strokeColor=#333333;")
    if ex:
        style += fx(*ex, *en)
    er.e(a, b, label, style, points=pts)


ONE, ZONE, MANY, ZMANY = "ERmandOne", "ERzeroToOne", "ERoneToMany", "ERzeroToMany"
users = table("USER", "users", 40, 40, ["PK uid", "fullName, email", "role (participant / staff / admin)", "sector, organization",
              "contactNumber, barangay", "profileComplete, status", "createdAt"], COLORS["user"])
notif = table("NOTIFICATION", "notifications", 40, 320, ["PK id", "FK recipientUserId", "type, title, message",
              "relatedRecordType, relatedRecordId", "isRead, readAt, createdAt"], COLORS["user"])
genr = table("GENERATED REPORT", "generatedReports", 40, 560, ["PK id", "FK generatedBy", "type (distribution, planting, monitoring, ...)",
             "date range, filters", "rowCount, fileName, createdAt"], COLORS["user"])
req = table("SEEDLING REQUEST", "seedlingRequests", 380, 40, ["PK id", "requestNumber, status", "FK participantId", "FK eventId",
            "items[ ] (inventoryId, quantity)", "workflow (sector, site, request letter)", "preferredReleaseDate",
            "preApprovalSchedule", "reviewedBy, approvedBy", "requestVersion"], COLORS["req"])
ident = table("REQUEST IDENTIFICATION", "requestIdentifications", 380, 400, ["PK requestId", "identificationType",
              "maskedIdNumber", "ciphertext, iv, authTag (AES-GCM)", "keyId, createdAt"], COLORS["req"])
inv = table("SEEDLING INVENTORY", "seedlingInventory", 720, 40, ["PK id", "inventoryNumber", "species, scientificName, category",
            "currentQuantity", "reservedQuantity, availableQuantity", "distributedQuantity", "stockStatus, isDeleted"], COLORS["inv"])
dist = table("DISTRIBUTION", "distributions", 720, 340, ["PK id", "distributionNumber, status", "FK requestId", "FK eventId",
             "FK participantId", "items[ ] (released quantities)", "totalQuantityReleased, releasedAt"], COLORS["ev"])
site = table("PLANTING SITE", "sites", 1060, 40, ["PK id", "siteId, siteName", "barangay, municipality", "latitude, longitude",
             "coverageRadiusMeters, boundary", "areaHectares, status"], COLORS["inv"])
ev = table("PLANTING EVENT", "events", 1060, 330, ["PK id", "eventId, name, type", "FK plantingSiteId", "FK sourceRequestId",
           "date, startTime, endTime", "seedlingItems[ ]", "status, recordStatus"], COLORS["ev"])
part = table("EVENT PARTICIPANT", "eventParticipants", 1400, 330, ["PK id", "FK eventId", "FK userId (registered only)",
             "participantType", "fullName", "joinedAt"], COLORS["ev"])
invt = table("EVENT INVITATION", "eventInvitations", 1400, 600, ["PK eventId", "FK requestId", "tokenHash, active",
             "expiresAt, revokedAt"], COLORS["ev"])
rep = table("PLANTING REPORT", "plantingReports", 720, 690, ["PK id", "plantingReportNumber", "FK requestId", "FK eventId",
            "FK participantId", "FK plantingSiteId", "quantityReleased, quantityPlanted", "acceptedQuantity",
            "verificationStatus, reportingProgress"], COLORS["rep"])
contrib = table("PLANTING CONTRIBUTION", "plantingContributions", 1060, 690, ["PK id", "FK reportId", "FK inventoryId",
                "FK contributorId", "species, quantity, leftoverQuantity", "photos[ ] (GPS, capture time, hash, flags)",
                "staffReviewStatus, verificationStatus"], COLORS["rep"])
ecs = table("EVIDENCE CAPTURE SESSION", "evidenceCaptureSessions", 1400, 930, ["PK id", "FK actorId", "FK siteId",
            "workflow, state, expiresAt", "nonceHash", "location (lat, lng, accuracy)", "insideBulan, insideAssignedSite"], COLORS["rep"])
vlog = table("VERIFICATION LOG", "verificationLogs", 380, 690, ["PK id", "FK plantingReportId", "action", "previousStatus, newStatus",
             "performedBy, performedByRole", "remarks, createdAt"], COLORS["rep"])
att = table("EVENT ATTENDANCE", "eventAttendance", 1400, 760, ["PK id", "FK eventId", "fullName, contactNumber",
            "address", "registeredAt"], COLORS["ev"])
hist = table("HISTORICAL PLANTING RECORD", "historicalPlantingRecords", 1060, 1080, ["PK id", "recordNumber, status", "FK siteId",
             "FK monitoringLifecycleId", "plantingDate, barangay", "treesPlanted[ ], totalTreesPlanted", "organizer, sourceOfInformation",
             "documents[ ]"], COLORS["mon"], w=300)
mon = table("MONITORING RECORD", "monitoringRecords", 720, 1080, ["PK id", "FK plantingReportId", "FK participantId",
            "FK siteId", "quantityPlanted", "startMonitoringDate, monitoringEndDate", "nextMonitoringDate",
            "history[ ] observations: monitoredDate, healthy / damaged / dead counts, survivalRate, condition, reviewStatus, photo"],
            COLORS["mon"], w=300)

rel(users, notif, ONE, ZMANY, "receives", (0.3, 1), (0.3, 0))
rel(users, genr, ONE, ZMANY, "generates", (0, 0.9), (0, 0.5), pts=[(20, 188), (20, 626)])
rel(users, req, ONE, ZMANY, "submits", (1, 0.3), (0, 0.3))
rel(req, ident, ONE, ZONE, "protects", (0.5, 1), (0.5, 0))
rel(inv, req, ONE, ZMANY, "requested in", (0, 0.25), (1, 0.25))
rel(req, dist, ONE, ZONE, "released as", (1, 0.7), (0, 0.3))
rel(site, ev, ONE, ZMANY, "hosts", (0.5, 1), (0.5, 0))
rel(req, ev, ZONE, ONE, "creates", (1, 0.55), (0, 0.3), pts=[(680, 250), (680, 230), (1030, 230), (1030, 380)])
rel(ev, part, ONE, ZMANY, "has", (1, 0.4), (0, 0.4))
rel(ev, invt, ONE, ZONE, "shares", (1, 0.85), (0, 0.5))
rel(ev, dist, ONE, ZMANY, "allocates", (0, 0.6), (1, 0.6))
rel(ev, rep, ONE, ZMANY, "is reported in", (0.3, 1), (0.8, 0))
rel(rep, contrib, ONE, MANY, "contains", (1, 0.3), (0, 0.3))
rel(inv, contrib, ONE, ZMANY, "planted as", (0.9, 1), (0.2, 0), pts=[(945, 280), (1010, 280), (1010, 660), (1110, 660)])
rel(ecs, contrib, ZONE, ZONE, "secures photo of", (0, 0.3), (1, 0.7))
rel(rep, vlog, ONE, ZMANY, "logged in", (0, 0.4), (1, 0.4))
rel(rep, mon, ONE, ZONE, "monitored by", (0.5, 1), (0.5, 0))
rel(site, mon, ONE, ZMANY, "located at", (1, 0.75), (0.5, 1), pts=[(1690, 151), (1690, 1330), (870, 1330)])
rel(ev, att, ONE, ZMANY, "records guests in", (1, 0.95), (0, 0.4), pts=[(1340, 488), (1340, 812)])
rel(site, hist, ONE, ZMANY, "location of", (1, 0.4), (1, 0.5), pts=[(1670, 99), (1670, 1172)])
rel(hist, mon, ONE, ZONE, "monitored by", (0, 0.5), (1, 0.4))
rel(users, rep, ONE, ZMANY, "files", (0.55, 1), (0, 0.15), pts=[(177, 300), (340, 300), (340, 660), (700, 660), (700, 715)])
er.v("<b>Legend</b><br>PK (primary key) = document ID, shown above the divider line; FK (foreign key) = field that stores another document's ID (Firestore document database).<br>"
     "Crow's-foot ends: one (‖), zero or one (o|), one or many (|&lt;), zero or many (o&lt;).<br>"
     "Embedded arrays (items[ ], photos[ ], history[ ]) are stored inside the parent document.<br>"
     "Technical collections (image hashes, upload quotas, counters, audit and access logs) are omitted.",
     40, 1080, 600, 104, "text;html=1;whiteSpace=wrap;fontSize=11;align=left;verticalAlign=top;strokeColor=#999999;fillColor=#fafafa;spacing=8;")
er.height = 1380
write(os.path.join(OUT, "06-erd.drawio"), [er])
print("ok")
