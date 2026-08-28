"use strict";

const { buildServer } = require("./app");

async function start() {
  const app = await buildServer();
  await app.listen({
    host: process.env.HOST ?? "0.0.0.0",
    port: Number(process.env.PORT ?? 3001),
  });
}

start().catch((error) => {
  console.error(error);
  process.exit(1);
});
