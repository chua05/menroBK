"""Copy defense/chapters/chapter4-7.tex into the paper folder with citation keys and screenshot placeholders."""
import os
import re

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "..", "chapters")

REP = {
    "~[1]": r"~\cite{lucid-dfd}", "~[2]": r"~\cite{lucid-uc}", "~[3]": r"~\cite{mindmanager}",
    "~[4],~[5]": r"~\cite{tan2026,rosil2026}", "~[18]": r"~\cite{singgalen2024}", "~[21]": r"~\cite{iso25010}",
    "~[22]": r"~\cite{leaflet}", "~[23]": r"~\cite{osm}",
}
CH4 = [
    (r"\textbf{React.js 19.} An open-source JavaScript library for building user interfaces from reusable components.",
     r"\textbf{React.js 19.} An open-source JavaScript library for building user interfaces from reusable components~\cite{react}."),
    (r"\textbf{Node.js and Express 5.} The runtime and web framework of the REST API",
     r"\textbf{Node.js and Express 5.} The JavaScript runtime~\cite{nodejs} and web framework~\cite{express} of the REST API"),
    (r"\textbf{Firebase Admin SDK.} Used by the backend", r"\textbf{Firebase Admin SDK.} Used by the backend~\cite{firebase}"),
    (r"\textbf{Git and GitHub.} Git was used", r"\textbf{Git and GitHub.} Git~\cite{git} was used"),
    ("figures/rad-model.png} % keep the existing RAD figure", "figures/rad-model.png}"),
    ("figures/gantt-chart.png} % keep the existing Gantt chart; confirm actual dates", "figures/gantt-chart.png}"),
]
SCREEN = (r"\providecommand{\screenshot}[1]{\IfFileExists{figures/screens/#1.png}"
          r"{\includegraphics[width=0.9\textwidth]{figures/screens/#1.png}}"
          r"{\fbox{\parbox[c][2.2in][c]{0.85\textwidth}{\centering\small [Screenshot to be inserted: figures/screens/#1.png]}}}}" "\n")

for n in (4, 5, 6, 7):
    with open(os.path.join(SRC, f"chapter{n}.tex"), encoding="utf8") as f:
        s = f.read()
    for a, b in REP.items():
        s = s.replace(a, b)
    s = s.replace("[htbp]", "[H]")
    if n == 4:
        for a, b in CH4:
            if b not in s:
                s = s.replace(a, b)
    if n == 5:
        s, k = re.subn(r"\\includegraphics\[width=0\.9\\textwidth\]\{figures/screens/([a-z0-9-]+)\.png\}", r"\\screenshot{\1}", s)
        print("screenshots:", k)
        if r"\providecommand{\screenshot}" not in s:
            s = SCREEN + s
    left = sorted(set(re.findall(r"~\[(\d+)\]", s)))
    print(f"chapter{n}: leftover numeric citations {left}")
    with open(os.path.join(HERE, f"chapter{n}.tex"), "w", encoding="utf8") as f:
        f.write(s)
