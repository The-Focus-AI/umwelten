# Notes service

A tiny agent service. Start it with `PORT=7801 SERVICE_TOKEN=dev-token node server.mjs` (Node 22+, no dependencies).

- `GET /health` — liveness.
- `POST /a2a` with `{"message": "..."}` — the agent endpoint, behind `Authorization: Bearer <SERVICE_TOKEN>`.
- `GET /mounted/<file>` — read a file from the Mounted directory `mounted/`.

Specs live in `docs/specs/`; verification runs go in `docs/runs/`.
