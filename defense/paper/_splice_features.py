import os
HERE = os.path.dirname(os.path.abspath(__file__))
p = os.path.join(HERE, "chapter5.tex")
s = open(p, encoding="utf8").read()
start = s.index(r"\subsection{Features and Functionalities}")
end = s.index(r"\subsection{Challenges and Troubleshooting}")
s = s[:start] + open(os.path.join(HERE, "_features.tex"), encoding="utf8").read() + s[end:]
first_line_end = s.index("\n")
s = (r"\providecommand{\screenshot}[1]{\IfFileExists{figures/screens/#1.jpg}"
     r"{\includegraphics[width=\textwidth]{figures/screens/#1.jpg}}"
     r"{\fbox{\parbox[c][2.2in][c]{0.85\textwidth}{\centering\small [Screenshot to be inserted: figures/screens/#1.jpg]}}}}"
     + s[first_line_end:])
s = s.replace("% Screenshots: add your own captures under figures/screens/ using the\n% file names below (or change them). [TO FILL: ...] needs group input.",
              "% Screenshots in figures/screens/ were captured from the running system with\n% fictional demo accounts. [TO FILL: ...] needs group input.")
open(p, "w", encoding="utf8").write(s)
print("spliced")
