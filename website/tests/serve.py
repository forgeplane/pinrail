"""Serves dist/ to the tests, at the port given.

`python3 -m http.server` lets only five connections wait. The browsers of
four workers open more at once, and one that is refused leaves its page
without a stylesheet or a script.
"""

import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class Server(ThreadingHTTPServer):
    request_queue_size = 128


handler = partial(SimpleHTTPRequestHandler, directory="dist")
Server(("127.0.0.1", int(sys.argv[1])), handler).serve_forever()
