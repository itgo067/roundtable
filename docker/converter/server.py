"""Roundtable document converter: a minimal HTTP wrapper around headless
LibreOffice (soffice --convert-to). Python stdlib only.

  GET  /health                         -> 200 {"status":"up"}
  POST /convert?from=docx&to=doc       -> converted bytes (body = source bytes)

One conversion at a time (LibreOffice profiles are not concurrency-safe), a
hard timeout per conversion, a body size cap and a fixed allowlist of
source/target formats. Each request runs in a fresh temporary directory that
is always deleted. Errors are JSON {"error": ...} with a 4xx/5xx status.
"""

import json
import os
import shutil
import signal
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("CONVERTER_PORT", "3000"))
MAX_BYTES = int(os.environ.get("CONVERTER_MAX_BYTES", str(30 * 1024 * 1024)))
TIMEOUT = int(os.environ.get("CONVERTER_TIMEOUT_SECONDS", "90"))
PROFILE_TEMPLATE = "/opt/converter/registrymodifications.xcu"

SOURCES = {"docx", "doc", "odt", "rtf", "xlsx", "xls", "ods", "pptx", "ppt", "odp", "html", "csv"}
# target extension -> LibreOffice filter
TARGETS = {
    "doc": "doc:MS Word 97",
    "docx": "docx:MS Word 2007 XML",
    "odt": "odt:writer8",
    "rtf": "rtf:Rich Text Format",
    "txt": "txt:Text (encoded):UTF8",
    "xls": "xls:MS Excel 97",
    "xlsx": "xlsx:Calc MS Excel 2007 XML",
    "ods": "ods:calc8",
    "ppt": "ppt:MS PowerPoint 97",
    "pptx": "pptx:Impress MS PowerPoint 2007 XML",
    "odp": "odp:impress8",
    "pdf": "pdf",
}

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

def _profile_dir() -> str:
    path = os.path.join(tempfile.gettempdir(), "lo-profile")
    user = os.path.join(path, "user")
    if not os.path.exists(os.path.join(user, "registrymodifications.xcu")):
        os.makedirs(user, exist_ok=True)
        shutil.copy(PROFILE_TEMPLATE, os.path.join(user, "registrymodifications.xcu"))
    return path


def convert(data: bytes, src: str, dst: str) -> bytes:
    work = tempfile.mkdtemp(prefix="conv-")
    try:
        source = os.path.join(work, f"input.{src}")
        with open(source, "wb") as fh:
            fh.write(data)
        out_dir = os.path.join(work, "out")
        os.makedirs(out_dir)
        cmd = [
            "soffice",
            f"-env:UserInstallation=file://{_profile_dir()}",
            "--headless",
            "--norestore",
            "--nolockcheck",
            "--nodefault",
            "--convert-to",
            TARGETS[dst],
            "--outdir",
            out_dir,
            source,
        ]
        with LOCK:
            proc = run_killing_group(cmd, TIMEOUT)
        produced = [f for f in os.listdir(out_dir) if f.endswith(f".{dst}")]
        if proc.returncode != 0 or not produced:
            raise RuntimeError(f"conversion failed (exit {proc.returncode})")
        with open(os.path.join(out_dir, produced[0]), "rb") as fh:
            return fh.read()
    finally:
        shutil.rmtree(work, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    server_version = "roundtable-converter"

    def log_message(self, fmt, *args):  # quiet access log; errors still go to stderr
        return

    def _json(self, status: int, payload: dict) -> None:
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
        url = urlparse(self.path)
        if url.path != "/convert":
            self._json(404, {"error": "not_found"})
            return
        query = parse_qs(url.query)
        src = (query.get("from") or [""])[0].lower()
        dst = (query.get("to") or [""])[0].lower()
        if src not in SOURCES or dst not in TARGETS or src == dst:
            self._json(400, {"error": "unsupported_conversion"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0:
            self._json(400, {"error": "empty_body"})
            return
        if length > MAX_BYTES:
            self._json(413, {"error": "too_large"})
            return
        data = self.rfile.read(length)
        try:
            out = convert(data, src, dst)
        except subprocess.TimeoutExpired:
            self._json(504, {"error": "timeout"})
            return
        except Exception as err:  # noqa: BLE001 - report, never crash the server
            self._json(422, {"error": str(err)[:200]})
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
