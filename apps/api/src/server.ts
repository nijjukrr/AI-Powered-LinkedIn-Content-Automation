import "dotenv/config";
import app from "./app.js";

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST?.trim() || "0.0.0.0";

const server = app.listen(port, host, () => {
  console.log(`LinkedIn Studio API listening on http://${host}:${port}`);
});

function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down HTTP server gracefully...`);
  server.close(() => {
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
