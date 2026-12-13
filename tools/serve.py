"""Serve docs/ on http://localhost:8765 for trying the web app locally.

    python tools/serve.py [port]

`python -m http.server` won't do on Windows: it takes file types from the registry, which
often maps .mjs to text/plain, and browsers refuse to run module scripts served that way
(the Sketch style's worker needs them). GitHub Pages serves them correctly.
Only reachable from this computer. Ctrl+C to stop.
"""
import functools
import http.server
import pathlib
import sys

DOCS = pathlib.Path(__file__).resolve().parent.parent / "docs"
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".onnx": "application/octet-stream",
    }


class Server(http.server.ThreadingHTTPServer):
    # On Windows, SO_REUSEADDR lets a second server bind a port that's already in use and
    # silently share it, so another project's server could answer instead. Fail loudly instead.
    allow_reuse_address = False
    daemon_threads = True


try:
    server = Server(("127.0.0.1", PORT), functools.partial(Handler, directory=str(DOCS)))
except OSError:
    sys.exit(f"Port {PORT} is already in use. Try another: python {sys.argv[0]} {PORT + 1}")
print(f"Serving {DOCS} at http://localhost:{PORT}/  (Ctrl+C to stop)")
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
