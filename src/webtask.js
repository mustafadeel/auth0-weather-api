"use strict";

function readContextValue(context, key) {
  for (const source of [context?.data, context?.secrets, context]) {
    const value = source?.[key];
    if (typeof value === "string") return value;
  }
  const environmentValue = process.env[key];
  return typeof environmentValue === "string" ? environmentValue : undefined;
}

function handler(context, request, response) {
  const { createExtensionApp } = require("./extension");
  const app = createExtensionApp((key) => readContextValue(context, key), request);
  app(request, response);
}

module.exports = handler;
