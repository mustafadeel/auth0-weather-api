"use strict";

const auth0FastifyApi = require("@auth0/auth0-fastify-api").default;
const Fastify = require("fastify");

const WEATHER_SCOPE = "read:weather";
const OPEN_METEO_GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
const OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

function requireConfig(value, name) {
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function weatherCondition(code) {
  const labels = {
    0: "Clear sky",
    1: "Mainly clear",
    2: "Partly cloudy",
    3: "Overcast",
    45: "Fog",
    48: "Rime fog",
    51: "Light drizzle",
    53: "Moderate drizzle",
    55: "Dense drizzle",
    61: "Slight rain",
    63: "Moderate rain",
    65: "Heavy rain",
    71: "Slight snow",
    73: "Moderate snow",
    75: "Heavy snow",
    80: "Rain showers",
    81: "Moderate rain showers",
    82: "Violent rain showers",
    95: "Thunderstorm",
  };
  return labels[code] ?? "Unknown";
}

async function fetchJson(fetchImpl, url) {
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(8_000) });
  } catch {
    throw new HttpError(502, "weather_provider_unavailable", "The weather provider is unavailable.");
  }

  if (!response.ok) throw new HttpError(502, "weather_provider_error", "The weather provider returned an error.");
  return response.json();
}

function createWeatherProvider(fetchImpl) {
  return async function weatherForCity(city) {
    const geocodingUrl = new URL(OPEN_METEO_GEOCODING_URL);
    geocodingUrl.search = new URLSearchParams({ count: "1", format: "json", language: "en", name: city }).toString();
    const geocoding = await fetchJson(fetchImpl, geocodingUrl);
    const location = Array.isArray(geocoding.results) ? geocoding.results[0] : undefined;
    if (!location) throw new HttpError(404, "city_not_found", `No weather location was found for ${city}.`);

    const forecastUrl = new URL(OPEN_METEO_FORECAST_URL);
    forecastUrl.search = new URLSearchParams({
      current: "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m",
      latitude: String(location.latitude),
      longitude: String(location.longitude),
      timezone: "auto",
    }).toString();
    const forecast = await fetchJson(fetchImpl, forecastUrl);
    const current = forecast.current;
    if (!current || typeof current !== "object") {
      throw new HttpError(502, "weather_provider_error", "The weather provider returned an incomplete forecast.");
    }

    return {
      current: {
        apparentTemperatureC: current.apparent_temperature,
        humidityPercent: current.relative_humidity_2m,
        precipitationMm: current.precipitation,
        temperatureC: current.temperature_2m,
        time: current.time,
        weather: weatherCondition(current.weather_code),
        weatherCode: current.weather_code,
        windSpeedKmh: current.wind_speed_10m,
      },
      location: {
        city: location.name,
        country: location.country,
        latitude: location.latitude,
        longitude: location.longitude,
        timezone: forecast.timezone ?? location.timezone,
      },
    };
  };
}

async function buildServer(options = {}) {
  const app = Fastify({ logger: options.logger ?? true });
  const domain = requireConfig(options.domain ?? process.env.AUTH0_DOMAIN, "AUTH0_DOMAIN");
  const audience = requireConfig(options.audience ?? process.env.AUTH0_AUDIENCE, "AUTH0_AUDIENCE");
  const weatherForCity = options.weatherForCity ?? createWeatherProvider(options.fetch ?? globalThis.fetch);

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof HttpError) {
      return reply.status(error.statusCode).send({ error: error.code, message: error.message });
    }
    return reply.status(500).send({ error: "internal_error", message: "Internal Server Error" });
  });

  app.get("/health", async () => ({ status: "ok" }));

  app.register(options.authPlugin ?? auth0FastifyApi, { audience, domain });
  app.after((error, done) => {
    if (error) return done(error);
    app.get(
      "/weather",
      {
        preHandler: app.requireAuth({ scopes: WEATHER_SCOPE }),
        schema: {
          querystring: {
            additionalProperties: false,
            properties: { city: { maxLength: 100, minLength: 1, type: "string" } },
            required: ["city"],
            type: "object",
          },
        },
      },
      async (request) => {
        const city = request.query.city.trim();
        if (!city) throw new HttpError(400, "invalid_city", "city must contain at least one non-space character.");
        return weatherForCity(city);
      },
    );
    done();
  });

  return app;
}

module.exports = { WEATHER_SCOPE, buildServer, createWeatherProvider };
