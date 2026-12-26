import pino from "pino";
import { isProduction } from "./env.js";

// pino-pretty is a dev dependency, so production logs plain JSON.
export const logger = pino(
  isProduction ? {} : { transport: { target: "pino-pretty" } },
);
