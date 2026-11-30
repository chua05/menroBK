"""Tiny helper for writing editable, uncompressed draw.io (.drawio) files."""
from xml.sax.saxutils import escape


def esc(s):
    return escape(s, {'"': "&quot;"})


FONT = "fontFamily=Helvetica;fontSize=11;"
EDGE = ("edgeStyle=orthogonalEdgeStyle;rounded=0;orthogonalLoop=1;jettySize=auto;html=1;"
        "endArrow=block;endFill=1;fontSize=10;labelBackgroundColor=#ffffff;strokeColor=#333333;")
STRAIGHT = ("edgeStyle=none;rounded=0;html=1;endArrow=block;endFill=1;fontSize=10;"
            "labelBackgroundColor=#ffffff;strokeColor=#333333;")


class Page:
    def __init__(self, name, width=1600, height=1200):
        self.name, self.width, self.height = name, width, height
        self.cells, self.n = [], 1

    def _id(self):
        self.n += 1
        return f"c{self.n}"

    def v(self, label, x, y, w, h, style, parent="1"):
        i = self._id()
        self.cells.append(
            f'<mxCell id="{i}" value="{esc(label)}" style="{esc(style)}" vertex="1" parent="{parent}">'
            f'<mxGeometry x="{x}" y="{y}" width="{w}" height="{h}" as="geometry"/></mxCell>')
        return i

    def e(self, s, t, label="", style=EDGE, points=None, extra="", lx=None, ly=None):
        i = self._id()
        pts = ""
        if points:
            pts = "<Array as=\"points\">" + "".join(
                f'<mxPoint x="{px}" y="{py}"/>' for px, py in points) + "</Array>"
        geo_attr = ""
        if lx is not None or ly is not None:
            geo_attr = f' x="{lx or 0}" y="{ly or 0}"'
        self.cells.append(
            f'<mxCell id="{i}" value="{esc(label)}" style="{esc(style + extra)}" edge="1" parent="1" '
            f'source="{s}" target="{t}"><mxGeometry{geo_attr} relative="1" as="geometry">{pts}'
            f'</mxGeometry></mxCell>')
        return i

    def xml(self, idx):
        return (f'<diagram id="p{idx}" name="{esc(self.name)}"><mxGraphModel dx="1400" dy="900" grid="1" '
                f'gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" '
                f'pageScale="1" pageWidth="{self.width}" pageHeight="{self.height}" math="0" shadow="0">'
                f'<root><mxCell id="0"/><mxCell id="1" parent="0"/>{"".join(self.cells)}</root>'
                f'</mxGraphModel></diagram>')


def mono(xml):
    """Force black-and-white output: white fills, black strokes and text."""
    import re
    xml = re.sub(r"fillColor=#(?!000000)[0-9a-fA-F]{6}", "fillColor=#ffffff", xml)
    xml = re.sub(r"strokeColor=#[0-9a-fA-F]{6}", "strokeColor=#000000", xml)
    xml = re.sub(r"fontColor=#[0-9a-fA-F]{6}", "fontColor=#000000", xml)
    xml = re.sub(r"border-color:#[0-9a-fA-F]{6}", "border-color:#000000", xml)
    return xml


def write(path, pages):
    body = mono("".join(p.xml(i) for i, p in enumerate(pages)))
    with open(path, "w", encoding="utf-8") as f:
        f.write('<mxfile host="drawio" agent="defense-diagrams" version="24.0.0">' + body + '</mxfile>\n')
