import { createRequire } from "node:module";
import http from "node:http";

const require = createRequire(import.meta.url);
const handler = require("../dist/extension.js");
const context = {
  data: {
    AUTH0_CLIENT_ID: "client",
    AUTH0_CLIENT_SECRET: "secret",
    AUTH0_DOMAIN: "tenant.example.auth0.com",
    EXTENSION_SECRET: "01234567890123456789012345678901",
  },
};

function request(port, method, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", method, path, port }, (response) => {
      let body = "";
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () => resolve({ body, location: response.headers.location, status: response.statusCode }));
    });
    req.on("error", reject);
    req.end();
  });
}

const server = http.createServer((request, response) => handler(context, request, response));
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

try {
  const port = server.address().port;
  const landing = await request(port, "GET", "/auth0-weather-api/");
  const health = await request(port, "GET", "/auth0-weather-api/health");
  const login = await request(port, "GET", "/auth0-weather-api/.extensions/setup/login");
  const provision = await request(port, "POST", "/auth0-weather-api/setup/provision");
  const weather = await request(port, "GET", "/auth0-weather-api/weather?city=Toronto");

  if (landing.status !== 200 || !landing.body.includes("Weather endpoint")) throw new Error(`Unexpected landing response: ${landing.status}`);
  if (health.status !== 200 || !health.body.includes('"status":"ok"')) throw new Error(`Unexpected health response: ${health.status}`);
  if (login.status !== 302 || !String(login.location).includes("/authorize")) throw new Error(`Unexpected login response: ${login.status}`);
  if (provision.status !== 401) throw new Error(`Expected unauthenticated provisioning to be rejected, received ${provision.status}`);
  if (weather.status !== 400 || !weather.body.includes("invalid_request")) throw new Error(`Unexpected unauthenticated weather response: ${weather.status}`);
  console.log(`landing=${landing.status} health=${health.status} login=${login.status} provision=${provision.status} weather=${weather.status}`);
} finally {
  await new Promise((resolve) => server.close(resolve));
}
