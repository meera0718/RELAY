import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

async function startServer(): Promise<void> {
  const config = loadConfig();
  const app: FastifyInstance = await buildApp(config);

  let isShuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    app.log.info({ signal }, "Shutting down RELAY backend server");
    try {
      await app.close();
      app.log.info("RELAY backend server closed cleanly");
      process.exit(0);
    } catch (error: unknown) {
      app.log.error({ err: error }, "Error during RELAY backend shutdown");
      process.exit(1);
    }
  };

  process.once("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  try {
    await app.listen({
      host: config.host,
      port: config.port,
    });
    app.log.info(
      {
        host: config.host,
        port: config.port,
        env: config.nodeEnv,
      },
      "RELAY backend server listening",
    );
  } catch (error: unknown) {
    app.log.fatal({ err: error }, "Failed to start RELAY backend server");
    try {
      await app.close();
    } catch {
      // Ignore secondary cleanup errors on failed startup.
    }
    process.exit(1);
  }
}

startServer().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : "Unknown startup failure";
  console.error(`RELAY backend bootstrap failed: ${message}`);
  process.exit(1);
});
