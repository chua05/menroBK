"""Build the full capstone paper: flattened .tex, PDF (MiKTeX pdflatex) and Word .docx (Pandoc).

Usage:  python build.py
Edit main.tex and chapter4-7.tex here, then rerun.
"""
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
NAME = "MENRO_Capstone_Paper"
LOCAL = os.environ.get("LOCALAPPDATA", "")
PDFLATEX = shutil.which("pdflatex") or os.path.join(LOCAL, "Programs", "MiKTeX", "miktex", "bin", "x64", "pdflatex.exe")
PANDOC = shutil.which("pandoc") or os.path.join(LOCAL, "Pandoc", "pandoc.exe")


def read(p):
    with open(os.path.join(HERE, p), encoding="utf8", errors="replace") as f:
        return f.read()


def write(p, s):
    with open(os.path.join(HERE, p), "w", encoding="utf8") as f:
        f.write(s)


# ------------------------------------------------------------- 1. flatten
src = read("main.tex")
src = re.sub(r"\\input\{(chapter\d)\}", lambda m: read(m.group(1) + ".tex"), src)

# ------------------------------------------------------------- 2. IEEE order
bib_start, bib_end = src.index(r"\begin{thebibliography}"), src.index(r"\end{thebibliography}")
body, bib = src[:bib_start], src[bib_start:bib_end]
items = re.split(r"(?=\\bibitem\{)", bib)
head, items = items[0], items[1:]
by_key = {re.match(r"\\bibitem\{([^}]+)\}", it).group(1): it.rstrip() + "\n" for it in items}
order = []
for group in re.findall(r"\\cite\{([^}]+)\}", body):
    for k in (x.strip() for x in group.split(",")):
        if k not in by_key:
            sys.exit(f"Citation key not in bibliography: {k}")
        if k not in order:
            order.append(k)
unused = [k for k in by_key if k not in order]
if unused:
    print("Uncited references (dropped):", ", ".join(unused))
src = body + head + "".join(by_key[k] for k in order) + src[bib_end:]
write(NAME + ".tex", src)
print(f"Wrote {NAME}.tex with {len(order)} references in citation order")

# ------------------------------------------------------------- 3. PDF
os.makedirs(os.path.join(HERE, "build"), exist_ok=True)
for i in range(3):
    r = subprocess.run([PDFLATEX, "-interaction=nonstopmode", "-halt-on-error", "-output-directory=build", NAME + ".tex"],
                       cwd=HERE, capture_output=True, text=True, encoding="utf8", errors="replace")
    if r.returncode != 0:
        print(r.stdout[-4000:])
        sys.exit("pdflatex failed")
shutil.copy(os.path.join(HERE, "build", NAME + ".pdf"), os.path.join(HERE, NAME + ".pdf"))
log = read(os.path.join("build", NAME + ".log"))
warn = [l for l in log.splitlines() if re.search(r"undefined|Overfull \\hbox \((\d{2,})", l)]
print(f"Wrote {NAME}.pdf; notable warnings: {len(warn)}")
for l in warn[:15]:
    print("  ", l)

# ------------------------------------------------------------- 4. DOCX
aux = read(os.path.join("build", NAME + ".aux"))
cites = dict(re.findall(r"\\bibcite\{([^}]+)\}\{(\d+)\}", aux))
labels = {k: v for k, v in re.findall(r"\\newlabel\{([^}]+)\}\{\{([^}]*)\}", aux)}
d = src
d = re.sub(r"^\\providecommand\{\\screenshot\}.*$", "", d, flags=re.M)


def screenshot(m):
    rel = f"figures/screens/{m.group(1)}.jpg"
    if os.path.exists(os.path.join(HERE, rel)):
        return r"\includegraphics[width=\textwidth]{" + rel + "}"
    return r"\emph{[Screenshot to be inserted: " + rel + "]}"


d = re.sub(r"\\screenshot\{([^}]+)\}", screenshot, d)
d = re.sub(r"~?\\cite\{([^}]+)\}", lambda m: " " + ", ".join(f"[{cites[k.strip()]}]" for k in m.group(1).split(",")), d)
d = re.sub(r"\\ref\{([^}]+)\}", lambda m: labels.get(m.group(1), "??"), d)


def number_captions(env, prefix):
    def fix(m):
        block = m.group(0)
        lab = re.search(r"\\label\{([^}]+)\}", block)
        if not lab or lab.group(1) not in labels:
            return block
        return block.replace(r"\caption{", r"\caption{" + f"{prefix} {labels[lab.group(1)]}: ", 1)
    return re.sub(r"\\begin\{" + env + r"\}.*?\\end\{" + env + r"\}", fix, d, flags=re.S)


d = number_captions("figure", "Fig.")
d = number_captions("table", "Table")
d = re.sub(r"\\includegraphics\[height=[^\]]*\]", r"\\includegraphics[width=0.62\\textwidth]", d)
# bibliography -> numbered paragraphs
bs, be = d.index(r"\begin{thebibliography}"), d.index(r"\end{thebibliography}") + len(r"\end{thebibliography}")
refs = re.findall(r"\\bibitem\{([^}]+)\}\s*(.*?)(?=\\bibitem\{|\\end\{thebibliography\})", d[bs:be], flags=re.S)
d = d[:bs] + "\\section*{References}\n\n" + "\n\n".join(f"[{cites[k]}] {t.strip()}" for k, t in refs) + "\n" + d[be:]
write(os.path.join("build", NAME + "_docx.tex"), d)
r = subprocess.run([PANDOC, os.path.join("build", NAME + "_docx.tex"), "-f", "latex", "-t", "docx", "--number-sections",
                    "--resource-path", HERE, "-o", NAME + ".docx"] +
                   (["--reference-doc", "reference.docx"] if os.path.exists(os.path.join(HERE, "reference.docx")) else []),
                   cwd=HERE, capture_output=True, text=True, encoding="utf8", errors="replace")
if r.returncode != 0:
    print(r.stderr)
    sys.exit("pandoc failed")
if r.stderr.strip():
    print("pandoc:", r.stderr.strip()[:1500])
print(f"Wrote {NAME}.docx")
