import { createApp } from "./app";
import { processRunQueue } from "./queue";
import type { Env } from "./env";

export { LeadRunWorkflow } from "@kripa/workflows";

const app = createApp();

const handler: ExportedHandler<Env> = {
  fetch: app.fetch,
  scheduled(controller, env, ctx) {
    const now = new Date(controller.scheduledTime ?? Date.now());
    ctx.waitUntil(
      processRunQueue(env, now).catch((error) => {
        console.error(
          "queue_process_failed",
          error instanceof Error ? error.message : String(error),
        );
      }),
    );
  },
};

export default handler;
