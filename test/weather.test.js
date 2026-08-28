"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fp = require("fastify-plugin");
const { buildServer, createWeatherProvider } = require("../src/app");

const testAuthPlugin = fp(async function testAuthPlugin(fastify) {
  fastify.decorate("requireAuth", ({ scopes }) => async (request, reply) => {
    if (!request.headers.authorization) {
      return reply.code(400).send({ error: "invalid_request", error_description: "No Authorization provided" });
    }
    if (request.headers["x-test-scope"] !== scopes) {
      return reply.code(403).send({ error: "insufficient_scope", error_description: "Insufficient scopes" });
    }
    request.user = { scope: scopes, sub: "auth0|weather-tester" };
  });
});

async function build(t) {
  const app = await buildServer({
    audience: "https://weather-api.example.com",
    authPlugin: testAuthPlugin,
    domain: "tenant.example.auth0.com",
    logger: false,
    weatherForCity: async (city) => ({
      current: { temperatureC: 21.5, weather: "Clear sky" },
      location: { city, country: "Canada", timezone: "America/Toronto" },
    }),
  });
  t.after(() => app.close());
  return app;
}

test("health is public", async (t) => {
  const app = await build(t);
  const response = await app.inject({ method: "GET", url: "/health" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { status: "ok" });
});

test("the Auth0 Fastify SDK protects weather when no token is sent", async (t) => {
  const app = await buildServer({
    audience: "https://weather-api.example.com",
    domain: "tenant.example.auth0.com",
    logger: false,
  });
  t.after(() => app.close());
  const response = await app.inject({ method: "GET", url: "/weather?city=Toronto" });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "invalid_request");
});

test("weather requires an access token", async (t) => {
  const app = await build(t);
  const response = await app.inject({ method: "GET", url: "/weather?city=Toronto" });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error, "invalid_request");
});

test("weather requires the read:weather scope", async (t) => {
  const app = await build(t);
  const response = await app.inject({
    headers: { authorization: "Bearer example-token", "x-test-scope": "read:profile" },
    method: "GET",
    url: "/weather?city=Toronto",
  });
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error, "insufficient_scope");
});

test("weather returns data to an authorized caller", async (t) => {
  const app = await build(t);
  const response = await app.inject({
    headers: { authorization: "Bearer example-token", "x-test-scope": "read:weather" },
    method: "GET",
    url: "/weather?city=Toronto",
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    current: { temperatureC: 21.5, weather: "Clear sky" },
    location: { city: "Toronto", country: "Canada", timezone: "America/Toronto" },
  });
});

test("weather provider maps Open-Meteo data", async () => {
  const urls = [];
  const weatherForCity = createWeatherProvider(async (url) => {
    urls.push(new URL(url));
    if (urls.length === 1) {
      return new Response(JSON.stringify({
        results: [{ country: "Canada", latitude: 43.7, longitude: -79.4, name: "Toronto", timezone: "America/Toronto" }],
      }));
    }
    return new Response(JSON.stringify({
      current: {
        apparent_temperature: 20.3,
        precipitation: 0,
        relative_humidity_2m: 50,
        temperature_2m: 21.5,
        time: "2026-08-28T12:00",
        weather_code: 0,
        wind_speed_10m: 10.4,
      },
      timezone: "America/Toronto",
    }));
  });

  const weather = await weatherForCity("Toronto");
  assert.equal(urls[0].origin, "https://geocoding-api.open-meteo.com");
  assert.equal(urls[1].origin, "https://api.open-meteo.com");
  assert.equal(urls[1].searchParams.get("latitude"), "43.7");
  assert.deepEqual(weather, {
    current: {
      apparentTemperatureC: 20.3,
      humidityPercent: 50,
      precipitationMm: 0,
      temperatureC: 21.5,
      time: "2026-08-28T12:00",
      weather: "Clear sky",
      weatherCode: 0,
      windSpeedKmh: 10.4,
    },
    location: {
      city: "Toronto",
      country: "Canada",
      latitude: 43.7,
      longitude: -79.4,
      timezone: "America/Toronto",
    },
  });
});
