import type { FastifyInstance } from "fastify";

import { authRoutes } from "../modules/auth/auth.route.js";

import { sessionRoutes } from "../modules/session/session.route.js";

import { analyticsRoutes } from "../modules/analytics/analytics.route.js";

import { screenRoutes } from "../modules/screen/screen.route.js";

import { billingRoutes } from "../modules/billing/billing.routes.js";

import { transcriptRoute } from "../modules/transcript/transcript.route.js";

import { goalRoutes } from "../modules/goals/goal.route.js";

import { audioCheckRoute } from "../modules/realtime/audio-check.route.js";

import { realtimeGateway } from "../modules/realtime/gateway.js";

export async function registerRoutes(app: FastifyInstance) {
  app.get(
    "/health",

    async () => {
      return {
        status: "ok",
      };
    },
  );

  await app.register(
    authRoutes,

    {
      prefix: "/api/auth",
    },
  );

  await app.register(sessionRoutes, {
    prefix: "/api/session",
  });

  await app.register(analyticsRoutes, {
    prefix: "/api/analytics",
  });

  await app.register(screenRoutes, {
    prefix: "/api/screen",
  });

  await app.register(billingRoutes, {
    prefix: "/api/billing",
  });

  await app.register(transcriptRoute, {
    prefix: "/api/transcript",
  });

  await app.register(goalRoutes, {
    prefix: "/api/goals",
  });

  await app.register(audioCheckRoute, {
    prefix: "/api/audio",
  });

  await realtimeGateway(app);
}

