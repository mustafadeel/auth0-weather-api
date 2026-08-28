"use strict";

const express = require("express");
const { buildServer, WEATHER_SCOPE } = require("./app");

const SETUP_ADMIN_PATH = "/.extensions/setup";
const SETUP_AUDIENCE = "urn:auth0-weather-api-setup";
const SETUP_SESSION_STORAGE_KEY = "auth0-weather-api:setup-token";
const APPLICATION_ACCESS = {
  client: { policy: "allow_all" },
  user: { policy: "allow_all" },
};

class ManagementApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function readConfig(config, key) {
  const value = config(key);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function toAuth0Domain(value) {
  try {
    return new URL(value).host;
  } catch {
    return value.replace(/^https?:\/\//, "").replace(/\/$/, "");
  }
}

function tenantOrigin(config) {
  const domain = readConfig(config, "AUTH0_DOMAIN");
  if (!domain) throw new Error("Auth0 runtime settings are unavailable. Update or reinstall the extension with its managed client enabled.");
  return `https://${toAuth0Domain(domain)}`;
}

function requestHeader(request, name) {
  if (typeof request.header === "function") {
    const value = request.header(name);
    if (typeof value === "string") return value;
  }

  const value = request.headers?.[name.toLowerCase()];
  return typeof value === "string" ? value : Array.isArray(value) ? value[0] : undefined;
}

function installedExtensionBaseUrl(config, request) {
  const webtaskUrl = request.x_wt?.ectx?.PUBLIC_WT_URL;
  if (typeof webtaskUrl === "string" && webtaskUrl) return webtaskUrl.replace(/\/$/, "");

  const configuredWebtaskUrl = readConfig(config, "PUBLIC_WT_URL");
  if (configuredWebtaskUrl) return configuredWebtaskUrl.replace(/\/$/, "");

  const protocol = requestHeader(request, "x-forwarded-proto") ?? request.protocol ?? "https";
  const host = requestHeader(request, "x-forwarded-host") ?? requestHeader(request, "host");
  if (!host) throw new Error("Unable to determine the installed Webtask URL.");

  const pathname = (request.originalUrl ?? request.url ?? "/").split("?", 1)[0];
  const routeSuffix = [
    "/.extensions/setup/login/callback",
    "/.extensions/setup/login",
    "/setup/provision",
    "/weather",
    "/health",
  ].find((suffix) => pathname.endsWith(suffix));
  const basePath = routeSuffix ? pathname.slice(0, -routeSuffix.length) : pathname === "/" ? "" : pathname;
  return `${protocol}://${host}${basePath}`.replace(/\/$/, "");
}

function publicApiBaseUrl(config, request) {
  const override = readConfig(config, "PUBLIC_BASE_URL");
  return override ? override.replace(/\/$/, "") : installedExtensionBaseUrl(config, request);
}

function resourceServerIdentifier(config, request) {
  return publicApiBaseUrl(config, request);
}

function weatherUrl(config, request) {
  return `${publicApiBaseUrl(config, request)}/weather`;
}

function extensionRoutes(path) {
  return [path, `/:extensionName${path}`];
}

function setupAdminAuth(config, request) {
  const extensionSecret = readConfig(config, "EXTENSION_SECRET");
  const domain = readConfig(config, "AUTH0_DOMAIN");
  if (!extensionSecret || !domain) return undefined;

  const extensionTools = require("auth0-extension-express-tools");
  const baseUrl = installedExtensionBaseUrl(config, request);
  const options = {
    audience: SETUP_AUDIENCE,
    baseUrl,
    clientName: "Auth0 Weather API",
    domain: toAuth0Domain(domain),
    noAccessToken: true,
    rta: toAuth0Domain(readConfig(config, "AUTH0_RTA") ?? domain),
    scopes: "read:resource_servers create:resource_servers update:tenant_settings",
    secret: extensionSecret,
    sessionStorageKey: SETUP_SESSION_STORAGE_KEY,
    urlPrefix: SETUP_ADMIN_PATH,
  };

  return {
    authenticate: extensionTools.middlewares.authenticateAdmins({
      audience: options.audience,
      baseUrl: options.baseUrl,
      secret: options.secret,
    }),
    routes: extensionTools.routes.dashboardAdmins(options),
  };
}

function managementCredentials(config) {
  const domain = readConfig(config, "AUTH0_DOMAIN");
  const clientId = readConfig(config, "AUTH0_CLIENT_ID");
  const clientSecret = readConfig(config, "AUTH0_CLIENT_SECRET");
  if (!domain || !clientId || !clientSecret) {
    throw new Error("The extension management client is unavailable. Update or reinstall the extension before provisioning its API.");
  }
  return { clientId, clientSecret, domain: toAuth0Domain(domain) };
}

async function managementAccessToken(config) {
  const credentials = managementCredentials(config);
  const response = await fetch(`https://${credentials.domain}/oauth/token`, {
    body: JSON.stringify({
      audience: `https://${credentials.domain}/api/v2/`,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      grant_type: "client_credentials",
    }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  if (!response.ok) throw new Error(`Unable to obtain a Management API token (${response.status}).`);

  const payload = await response.json();
  if (typeof payload.access_token !== "string" || !payload.access_token) {
    throw new Error("The Management API token response did not contain an access token.");
  }
  return { domain: credentials.domain, token: payload.access_token };
}

async function managementApiJson(domain, token, path, options = {}) {
  const response = await fetch(`https://${domain}/api/v2/${path}`, {
    ...options,
    headers: {
      authorization: `Bearer ${token}`,
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const text = await response.text();
  let payload;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
  }
  if (!response.ok) {
    const detail = typeof payload?.message === "string" ? `: ${payload.message}` : "";
    throw new ManagementApiError(`Management API request failed (${response.status})${detail}`, response.status);
  }
  return payload;
}

async function listResourceServers(domain, token) {
  const resourceServers = [];
  const perPage = 100;
  for (let page = 0; page < 20; page += 1) {
    const result = await managementApiJson(domain, token, `resource-servers?page=${page}&per_page=${perPage}`);
    const currentPage = Array.isArray(result)
      ? result
      : Array.isArray(result?.resource_servers)
        ? result.resource_servers
        : [];
    resourceServers.push(...currentPage.filter((resource) => resource && typeof resource.id === "string" && typeof resource.identifier === "string"));
    if (currentPage.length < perPage) break;
  }
  return resourceServers;
}

async function createResourceServer(domain, token, identifier, includeApplicationAccess) {
  const payload = {
    identifier,
    name: "Auth0 Weather API",
    scopes: [{ description: "Read current weather conditions.", value: WEATHER_SCOPE }],
    signing_alg: "RS256",
    ...(includeApplicationAccess ? { subject_type_authorization: APPLICATION_ACCESS } : {}),
  };
  return managementApiJson(domain, token, "resource-servers", {
    body: JSON.stringify(payload),
    method: "POST",
  });
}

async function ensureResourceServer(config, identifier) {
  const { domain, token } = await managementAccessToken(config);
  const existing = (await listResourceServers(domain, token)).find((resource) => resource.identifier === identifier);
  if (existing) {
    return {
      applicationAccess: "existing_resource_not_modified",
      audience: identifier,
      resourceServerId: existing.id,
      status: "reused",
    };
  }

  try {
    const created = await createResourceServer(domain, token, identifier, true);
    return {
      applicationAccess: "allow_all",
      audience: identifier,
      resourceServerId: created.id,
      status: "created",
    };
  } catch (error) {
    // Older tenants may not expose the API authorization-policies feature.
    // Their legacy behavior remains valid, so create the API without that optional field.
    if (!(error instanceof ManagementApiError) || error.status !== 400) throw error;
    const created = await createResourceServer(domain, token, identifier, false);
    return {
      applicationAccess: "legacy_tenant_default",
      audience: identifier,
      resourceServerId: created.id,
      status: "created",
    };
  }
}

async function setResourceParameterCompatibilityProfile(config) {
  const { domain, token } = await managementAccessToken(config);
  await managementApiJson(domain, token, "tenants/settings", {
    body: JSON.stringify({ resource_parameter_profile: "compatibility" }),
    method: "PATCH",
  });
  return "compatibility";
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function escapeInlineJson(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function landingPage({ apiAudience, apiUrl, setupAvailable, setupBaseUrl }) {
  const setup = setupAvailable
    ? `<section class="setup"><h2>Tenant setup</h2><p id="setup-status">Provision the Auth0 API and enable the compatibility profile before requesting a token.</p><button id="setup-button" type="button">Sign in and provision</button><p class="fine-print">The setup uses the extension-owned Management API client. It creates an RS256 API with <code>read:weather</code> and enables application access for user and client flows.</p><script>const setup=${escapeInlineJson({ endpoint: `${setupBaseUrl}/setup/provision`, login: `${setupBaseUrl}${SETUP_ADMIN_PATH}/login`, storageKey: SETUP_SESSION_STORAGE_KEY })};const button=document.getElementById("setup-button"),status=document.getElementById("setup-status");const token=sessionStorage.getItem(setup.storageKey);if(token){button.disabled=true;status.textContent="Provisioning the Auth0 API…";fetch(setup.endpoint,{method:"POST",headers:{Authorization:"Bearer "+token}}).then(async response=>({ok:response.ok,body:await response.json()})).then(result=>{if(!result.ok)throw new Error(result.body.message||"Setup failed.");status.textContent="API "+result.body.status+". Compatibility profile: "+result.body.resourceParameterProfile+". Audience: "+result.body.audience;button.remove();}).catch(error=>{button.disabled=false;status.textContent="Setup failed: "+error.message;});}else{button.addEventListener("click",()=>{window.location.assign(setup.login);});}</script></section>`
    : "<section class=\"setup\"><h2>Tenant setup unavailable</h2><p>Reimport or update the extension so Auth0 can create its managed setup client.</p></section>";

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Auth0 Weather API</title><style>body{margin:0;background:#f6f8fb;color:#172033;font:16px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}main{width:min(760px,calc(100% - 40px));margin:56px auto}.eyebrow{color:#58627a;font-size:.78rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase}h1{font-size:2.4rem;line-height:1.15;margin:.35rem 0 .75rem}h2{font-size:1.2rem;margin:0 0 .5rem}.card,section{background:#fff;border:1px solid #e1e6ef;border-radius:14px;box-shadow:0 8px 30px #15213a0a;margin-top:20px;padding:24px}.endpoint{background:#f3f6fb;border-radius:8px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere;padding:13px}button{background:#635bff;border:0;border-radius:8px;color:#fff;cursor:pointer;font:inherit;font-weight:650;padding:10px 15px}button:disabled{opacity:.65;cursor:wait}.fine-print{color:#58627a;font-size:.9rem;margin-bottom:0}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}</style></head><body><main><div class="eyebrow">Auth0 Custom Extension</div><h1>Weather API</h1><p>Use an Auth0 access token with <code>read:weather</code> to retrieve current conditions from Open-Meteo.</p><div class="card"><h2>Weather endpoint</h2><div class="endpoint">GET ${escapeHtml(apiUrl)}?city=Toronto</div><p class="fine-print">Auth0 API identifier: <code>${escapeHtml(apiAudience)}</code></p></div>${setup}</main></body></html>`;
}

function requestForFastify(request) {
  const extensionName = request.params?.extensionName;
  if (!extensionName) return () => {};

  const originalUrl = request.url;
  const prefix = `/${extensionName}`;
  if (originalUrl === prefix || originalUrl.startsWith(`${prefix}/`)) request.url = originalUrl.slice(prefix.length) || "/";
  return () => {
    request.url = originalUrl;
  };
}

async function handleWeatherRequest(config, request, response) {
  const domain = toAuth0Domain(readConfig(config, "AUTH0_DOMAIN") ?? "");
  if (!domain) throw new Error("Auth0 runtime settings are unavailable. Update or reinstall the extension with its managed client enabled.");

  const weatherApi = await buildServer({
    audience: resourceServerIdentifier(config, request),
    domain,
    logger: false,
  });
  await weatherApi.ready();
  const restoreRequest = requestForFastify(request);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    restoreRequest();
    void weatherApi.close();
  };
  response.once("finish", close);
  response.once("close", close);
  weatherApi.server.emit("request", request, response);
}

function createExtensionApp(config, initialRequest) {
  const app = express();
  // Auth0's dashboard-admin login uses response_mode=form_post. Without this
  // parser, its id_token is unavailable and the callback fails with HTTP 400.
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  const setupAuth = initialRequest ? setupAdminAuth(config, initialRequest) : undefined;
  if (setupAuth) {
    app.use(setupAuth.routes);
    app.use("/:extensionName", setupAuth.routes);
  }

  app.get(extensionRoutes("/"), (request, response, next) => {
    try {
      const setupBaseUrl = installedExtensionBaseUrl(config, request);
      response.type("html").send(landingPage({
        apiAudience: resourceServerIdentifier(config, request),
        apiUrl: weatherUrl(config, request),
        setupAvailable: Boolean(setupAuth),
        setupBaseUrl,
      }));
    } catch (error) {
      next(error);
    }
  });

  app.get(extensionRoutes("/health"), (_request, response) => {
    response.status(200).json({ runtime: process.version, status: "ok" });
  });

  if (setupAuth) {
    app.post(extensionRoutes("/setup/provision"), setupAuth.authenticate, async (request, response, next) => {
      try {
        const audience = resourceServerIdentifier(config, request);
        const resourceServer = await ensureResourceServer(config, audience);
        const resourceParameterProfile = await setResourceParameterCompatibilityProfile(config);
        response.status(200).json({
          ...resourceServer,
          issuer: tenantOrigin(config),
          resourceParameterProfile,
          weatherUrl: weatherUrl(config, request),
        });
      } catch (error) {
        next(error);
      }
    });
  }

  app.all(extensionRoutes("/weather"), (request, response, next) => {
    void handleWeatherRequest(config, request, response).catch(next);
  });

  app.use((error, _request, response, _next) => {
    const candidateStatus = error && typeof error === "object" ? error.status ?? error.statusCode : undefined;
    const status = typeof candidateStatus === "number" && candidateStatus >= 400 && candidateStatus <= 599 ? candidateStatus : 500;
    if (status >= 500) console.error("[auth0-weather-api] request failed", error);
    else console.warn(`[auth0-weather-api] request rejected (${status})`);
    if (!response.headersSent) response.status(status).json({
      error: status < 500 ? "request_failed" : "internal_error",
      message: status < 500 && error instanceof Error ? error.message : "Internal Server Error",
    });
  });

  return app;
}

module.exports = {
  APPLICATION_ACCESS,
  WEATHER_SCOPE,
  createExtensionApp,
  resourceServerIdentifier,
};
