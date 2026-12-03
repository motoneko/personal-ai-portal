# Private Ark media adapter

This optional container connects Sub2API 0.2.22 to Ark without patching Sub2API.
It has no published port. Sub2API remains responsible for user authentication,
quotas, billing and persistent task ownership (user + API key + group).
Only trusted Sub2API administrators may know the separate bridge credential.

## Behavior

- Image aliases `gpt-image-seedream-5-5` and `gpt-image-seedream-5-0-flash`
  pass Sub2API's image-model checks. The adapter then replaces them with
  `doubao-seedream-5-5-261028` and `doubao-seedream-5-0-flash-260915`.
  Configure **identity** mappings in Sub2API; do not map to native names there.
- Generation JSON parameters (including image references and streaming) are
  preserved. JSON bodies are limited to 8 MiB. Multipart `/images/edits` is not
  implemented; use Ark's `image` field on `/images/generations` for editing.
- Seedance creation and deletion pass through without retries. On GET task 404,
  query the official task list with `filter.task_ids=<original ID>&page_size=1`.
  Return only an exact ID match, preserving status, content, usage and errors.
  Never expose the list endpoint to callers. Do not send users directly here:
  Sub2API must enforce task ownership before forwarding a query.
- Six tested Seedance models are allowed. The `stress` endpoint is excluded
  because it failed with `InternalServiceError` during validation.
- Upstream is fixed to the official Beijing Ark endpoint. Redirects are refused;
  only the upstream credential is forwarded, never the caller's bridge token.
- Four concurrent requests, bounded request/lookup memory and streaming response
  forwarding. No request logging. `/healthz` is internal and unauthenticated.

## Deploy after PR CI succeeds

Create `.env.ark-media` privately on the server, mode 0600:

```
ARK_API_KEY=<existing Ark API key>
ARK_BRIDGE_TOKEN=<independent random secret, at least 32 characters>
```

Run `docker compose -f compose.ark-media.yml up -d --build` from this repository.
This standalone compose file does not recreate the portal or Obsidian services.
For portal deployments continue using BOTH compose.yml and compose.obsidian.yml.

For ONLY the Ark image/video accounts, set the base URL to
`http://qizhan-ark-media:8093/api/v3` and API key to `ARK_BRIDGE_TOKEN`.
Enable the group's image permission and video account's `seedance` capability.
Images use the two aliases above; videos retain their six native model IDs.
Clients keep `https://sg.996cjz.com/v1`; video tasks use
`/v1/contents/generations/tasks` and `/v1/contents/generations/tasks/{id}`.

Keep native text/embedding accounts and all cjz settings unchanged. Store a
private account configuration snapshot before switching. Confirm Sub2API allows
this internal HTTP upstream; never disable global upstream URL security to do so.
Model prices must be configured from the actual provider agreement, not assumed
from a similarly named GPT model. A zero local cost does not mean free upstream.

Validate image output and the video create/query lifecycle through Sub2API, plus
cross-key task isolation. Roll back by disabling media accounts and restoring
their saved configuration, then stop this service. Existing text traffic does not
need a restart.

Protocol: https://docs.volcengine.com/docs/ark/list-video-generation-tasks-api?lang=zh
