# Collaboration rooms integration

The `/rooms/` module is provided by [qizhan-dev-rooms](https://github.com/motoneko/qizhan-dev-rooms). Its API uses `/codex/api/rooms/` so the existing HttpOnly control cookie stays within its original `/codex/` path. Portal authentication is checked for every HTML, asset and API request; anonymous responses never disclose module data or titles.

The portal signs timestamp, random nonce, portal session digest, method, path and body hash with a separate `ROOMS_GATEWAY_KEY`. It strips client signatures and authorization, forwards only the control cookie to room API routes, and never forwards the portal password/session cookie. The rooms service must remain on the Docker private network with no public port.

Create a private `.rooms.env` with a random `ROOMS_GATEWAY_KEY` (at least 32 characters); use the same key in the rooms service. Existing production deployments with Obsidian and Claude must use all overlays:

```sh
docker compose -f compose.yml -f compose.obsidian.yml -f compose.claude.yml -f compose.rooms.yml up -d
```

Keep `.env`, `.claude.env`, `.rooms.env`, the Obsidian config, Claude volumes and room database private. The portal receives no Git tokens and no notes write access. Rollback uses the same four overlay files and a known-good portal image; do not delete volumes. Disabling only rooms can remove the final overlay while preserving the Obsidian/Claude overlays.
