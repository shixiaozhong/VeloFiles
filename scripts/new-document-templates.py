"""Regenerate the blank Office assets. Not required to build or run VeloFiles.
Use python-docx 1.2.0, python-pptx 1.0.2, openpyxl 3.1.5 and lxml 6.2.1.
"""
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

from docx import Document
from lxml import etree
from openpyxl import Workbook, load_workbook
from pptx import Presentation


def save_blank(document, suffix):
    folder = Path(__file__).resolve().parents[1] / "ext/explorer-fs/src/templates"
    folder.mkdir(exist_ok=True)
    output = folder / ("blank." + suffix)
    data = BytesIO()
    document.save(data)
    with ZipFile(data) as source, ZipFile(output, "w") as target:
        for path in sorted(source.namelist()):
            if path.startswith("docProps/thumbnail") or path == "docProps/core.xml":
                continue
            content = source.read(path)
            if path in ("_rels/.rels", "[Content_Types].xml"):
                root = etree.fromstring(content)
                for entry in list(root):
                    part = (entry.get("Target") or entry.get("PartName") or "").lstrip("/")
                    if part.startswith("docProps/thumbnail") or part == "docProps/core.xml":
                        root.remove(entry)
                content = etree.tostring(root, encoding="UTF-8", xml_declaration=True)
            target.writestr(ZipInfo(path), content, compress_type=ZIP_DEFLATED)
    return output


if __name__ == "__main__":
    doc = Document()
    doc.add_paragraph()
    word = Document(save_blank(doc, "docx"))
    workbook = load_workbook(save_blank(Workbook(), "xlsx"))
    assert len(word.paragraphs) == 1 and workbook.active["A1"].value is None
    slides = Presentation()
    slides.slides.add_slide(slides.slide_layouts[0])
    presentation = Presentation(save_blank(slides, "pptx"))
    assert len(presentation.slides) == 1
