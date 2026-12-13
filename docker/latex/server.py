"""Roundtable LaTeX compiler: a minimal HTTP wrapper around latexmk.

  GET  /health    -> 200 {"status":"up"}
  POST /compile   -> PDF bytes. Body: a zip with main.tex (+ references.bib,
                     figures/...). Header X-Engine: pdflatex (default) | xelatex.

Safety: zip entries are size/count capped and must be relative paths without
"..". latexmk runs with -no-shell-escape, a hard timeout and paranoid file
access (openin_any/openout_any=p from the image env), in a fresh temporary
folder that is always deleted. One compilation at a time.
"""

import io
import json
import os
import shutil
import signal
import subprocess
import tempfile
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = int(os.environ.get("LATEX_PORT", "3000"))
MAX_BODY = int(os.environ.get("LATEX_MAX_BYTES", str(30 * 1024 * 1024)))
MAX_UNZIPPED = int(os.environ.get("LATEX_MAX_UNZIPPED_BYTES", str(60 * 1024 * 1024)))
MAX_FILES = 200
TIMEOUT = int(os.environ.get("LATEX_TIMEOUT_SECONDS", "90"))
MAX_PDF = int(os.environ.get("LATEX_MAX_PDF_BYTES", str(40 * 1024 * 1024)))
LOCK = threading.Lock()



def run_killing_group(cmd, timeout, cwd=None):
    """subprocess.run with a timeout that kills the WHOLE process group.

    latexmk / soffice are wrappers: subprocess.run's timeout kills only them and
    leaves pdflatex / soffice.bin running forever (a `\\def\\x{\\x}\\x` loops
    at 100% CPU). A new session puts the tool and its children in one group.
    """
    proc = subprocess.Popen(
        cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True
    )
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.communicate()
        raise
    return subprocess.CompletedProcess(cmd, proc.returncode, out, err)

def safe_extract(data: bytes, dest: str) -> None:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        infos = zf.infolist()
        if len(infos) > MAX_FILES:
            raise ValueError("too many files")
        if sum(i.file_size for i in infos) > MAX_UNZIPPED:
            raise ValueError("project too large")
        for info in infos:
            name = info.filename
            if name.startswith("/") or "\\" in name or ".." in name.split("/"):
                raise ValueError("unsafe path")
            target = os.path.join(dest, name)
            if info.is_dir():
                os.makedirs(target, exist_ok=True)
                continue
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out, 1024 * 1024)


def compile_project(data: bytes, engine: str) -> bytes:
    work = tempfile.mkdtemp(prefix="tex-")
    try:
        safe_extract(data, work)
        if not os.path.isfile(os.path.join(work, "main.tex")):
            raise ValueError("main.tex missing")
        flag = "-xelatex" if engine == "xelatex" else "-pdf"
        cmd = [
            "latexmk", flag, "-interaction=nonstopmode", "-halt-on-error",
            "-no-shell-escape", "-file-line-error", "main.tex",
        ]
        with LOCK:
            proc = run_killing_group(cmd, TIMEOUT, cwd=work)
        pdf = os.path.join(work, "main.pdf")
        if proc.returncode != 0 or not os.path.isfile(pdf):
            log = ""
            log_path = os.path.join(work, "main.log")
            if os.path.isfile(log_path):
                with open(log_path, encoding="utf-8", errors="replace") as fh:
                    lines = [l for l in fh.read().splitlines() if l.startswith("!") or ".tex:" in l]
                log = "\n".join(lines[:8])
            raise RuntimeError(f"LaTeX compilation failed. {log}".strip())
        if os.path.getsize(pdf) > MAX_PDF:
            raise RuntimeError("PDF too large")
        with open(pdf, "rb") as fh:
            return fh.read()
    finally:
        shutil.rmtree(work, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "roundtable-latex"

    def log_message(self, fmt, *args):
        return

    def _json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if urlparse(self.path).path == "/health":
            self._json(200, {"status": "up"})
        else:
            self._json(404, {"error": "not_found"})

    def do_POST(self):
        if urlparse(self.path).path != "/compile":
            self._json(404, {"error": "not_found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            self._json(413 if length > 0 else 400, {"error": "bad_size"})
            return
        engine = (self.headers.get("X-Engine") or "pdflatex").lower()
        data = self.rfile.read(length)
        try:
            pdf = compile_project(data, "xelatex" if engine == "xelatex" else "pdflatex")
        except subprocess.TimeoutExpired:
            self._json(504, {"error": "timeout"})
            return
        except Exception as err:  # noqa: BLE001
            self._json(422, {"error": str(err)[:600]})
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf")
        self.send_header("Content-Length", str(len(pdf)))
        self.end_headers()
        self.wfile.write(pdf)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
