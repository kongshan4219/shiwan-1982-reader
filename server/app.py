#!/usr/bin/env python3
"""Optional FastAPI server for 《十万个为什么（1982年版·14册全集）》 Web Project.

Serves the complete static web app (index.html, web/, data/, assets/) AND,
when original 1982 PDFs are present in source/pdfs/, enables side-by-side
original scanned page viewing via /api/scan/{volume_id}/{book_page}.
"""
import io
import json
import sys
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

CATALOG_PATH = ROOT / "data" / "catalog.json"
PDF_DIR = ROOT / "source" / "pdfs"

app = FastAPI(title="十万个为什么（1982年版·14册全集）阅读器")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

def load_catalog():
    if not CATALOG_PATH.exists():
        return {"volumes": []}
    return json.loads(CATALOG_PATH.read_text(encoding="utf-8"))

@app.get("/api/health")
def health():
    has_pdfs = PDF_DIR.exists() and any(PDF_DIR.glob("*.pdf"))
    return {"status": "ok", "hasPdfs": has_pdfs}

@app.get("/api/scan/{volume_id}/{book_page}")
def get_original_scan(volume_id: str, book_page: int):
    from ocr_utils import extract_page_image
    cat = load_catalog()
    vol = next((v for v in cat.get("volumes", []) if v["id"] == volume_id), None)
    if not vol:
        raise HTTPException(404, f"Volume not found: {volume_id}")
    pdf_path = PDF_DIR / vol["pdf"]
    if not pdf_path.exists():
        raise HTTPException(404, f"PDF not found: {vol['pdf']}")
    pdf_idx = vol.get("bodyStartPdfIdx", 14) + book_page - 1
    if pdf_idx < 0 or pdf_idx >= vol.get("totalPdfPages", 999):
        raise HTTPException(400, f"Page out of range: {book_page}")
    img = extract_page_image(str(pdf_path), pdf_idx)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return Response(content=buf.getvalue(), media_type="image/png")

for mount_name in ("web", "data", "assets"):
    p = ROOT / mount_name
    if p.exists():
        app.mount(f"/{mount_name}", StaticFiles(directory=str(p)), name=mount_name)

@app.get("/")
def serve_root():
    return FileResponse(str(ROOT / "index.html"))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8765)
