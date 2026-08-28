# Auth0 Weather API Custom Extension

A deployable Auth0 Custom Extension that runs a Fastify API behind an Auth0 access token. The protected endpoint is:

```text
GET /weather?city=Toronto
```

It uses [`@auth0/auth0-fastify-api`](https://github.com/auth0/auth0-fastify/tree/main/packages/auth0-fastify-api) and requires the `read:weather` scope. Current conditions come from Open-Meteo, so no weather-provider key is needed.

The repository includes the Custom Extension loader and generated deployment files:

- `webtask.json` — complete Node 22 extension manifest.
- `index.js` and `build/bundle.js` — files used by the legacy Custom Extension repository loader.
- `dist/extension.js` and `dist/package.zip` — compiled deployment artifacts.

## What setup does

After the extension is imported, its landing page offers **Sign in and provision**. Only that Dashboard-admin-protected action can alter the tenant. It:

1. creates or reuses the resource server whose identifier is the public extension base URL;
2. creates `read:weather` with an RS256 signing algorithm;
3. creates new APIs with `subject_type_authorization.user.policy` and `.client.policy` set to `allow_all`, so user- and client-initiated applications can request it without an unanticipated client-grant block;
4. sets `resource_parameter_profile` to `compatibility` through the Management API `PATCH /api/v2/tenants/settings` endpoint.

An existing API with the same identifier is intentionally not modified. Review its scope and application-access policy yourself before using it.

The dashboard-admin callback accepts Auth0's `response_mode=form_post`; `express.urlencoded()` is deliberately registered before the setup routes. Omitting it leaves `id_token` unread and produces `Login failed. Invalid token.` with a 400 response.

## Build

```sh
npm install
npm run verify
```

`npm run build` regenerates `build/bundle.js`, `dist/extension.js`, `dist/package.json`, and `dist/package.zip`. Commit these generated files: the legacy importer reads them directly from the repository.

## Deploy to `genai-574273613646507`

1. Create a **public** GitHub repository, update the two `repository` fields in `package.json` and `webtask.json`, then build and commit all generated files.
2. Push the same release to both `main` and `master`. The legacy Custom Extension importer reads the `master` branch.
3. Import or update the Custom Extension from the public repository. A manifest or settings-schema change needs a full extension update/reinstall.
4. Open the installed extension at:

   ```text
   https://genai-574273613646507.ca.webtask.run/auth0-weather-api/
   ```

5. Select **Sign in and provision**. The page displays the exact API identifier and `/weather` URL after success.

The default resource-server identifier will be:

```text
https://genai-574273613646507.ca.webtask.run/auth0-weather-api
```

If the endpoint is exposed through a proxy or custom domain, set the optional `PUBLIC_BASE_URL` extension setting to that absolute origin before provisioning. It becomes the API identifier; changing it later creates a different audience.

## Call the API

Request an Auth0 JWT access token for the displayed API identifier and scope `read:weather`, then call:

```sh
curl \
  -H "Authorization: Bearer <access-token>" \
  "https://genai-574273613646507.ca.webtask.run/auth0-weather-api/weather?city=Toronto"
```

`GET /health` is public and reports the active Node runtime. `GET /weather` returns `400`, `401`, or `403` when the authorization header, token, or scope is invalid.

## Local development

The normal server mode accepts explicit configuration:

```sh
AUTH0_DOMAIN=genai-574273613646507.ca.auth0.com \
AUTH0_AUDIENCE=https://weather-api.example.com \
npm start
```

The production extension derives those values from its Auth0 runtime configuration and public Webtask URL instead. Do not copy an MCP token to this API: a Forms MCP token has a different audience. The later MCP tool should obtain a token for this Weather API identifier with `read:weather` before calling it.
