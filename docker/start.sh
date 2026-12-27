#!/bin/sh
set -e

# nginx serves the GUI on :80 and proxies /mcp, /health and /remote-control.
nginx

# The MCP backend owns the diagram state and the remote-control WebSocket.
# Bind to all interfaces inside the container; ports are published by Docker.
exec node dist/main-http.js --host 0.0.0.0 --port 3000
