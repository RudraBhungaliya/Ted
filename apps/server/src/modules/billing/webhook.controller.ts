import type { FastifyReply, FastifyRequest } from "fastify";

import { logger } from "../../config/logger.js";
import { billingService } from "./billing.service.js";
import { verifyWebhookSignature } from "./helpers/verify.signature.js";

type RazorpayWebhookBody = {
  event?: string;
  payload?: {
    payment?: { entity?: { id?: string; order_id?: string } };
    order?: { entity?: { id?: string } };
  };
};

export class WebhookController {
  async razorpayWebhook(request: FastifyRequest, reply: FastifyReply) {
    const signature = request.headers["x-razorpay-signature"];
    const { rawBody } = request;

    if (
      typeof signature !== "string" ||
      !rawBody ||
      !verifyWebhookSignature(rawBody, signature)
    ) {
      return reply.status(401).send({
        success: false,
        message: "Invalid signature",
      });
    }

    const { event, payload } = request.body as RazorpayWebhookBody;

    if (event !== "payment.captured" && event !== "order.paid") {
      return reply.send({ success: true, status: "ignored" });
    }

    const payment = payload?.payment?.entity;
    const orderId = payment?.order_id ?? payload?.order?.entity?.id;

    if (!payment?.id || !orderId) {
      logger.warn({ event }, "Razorpay webhook has no payment or order id");
      return reply.send({ success: true, status: "ignored" });
    }

    // Unexpected failures propagate as 500 so that Razorpay retries. Orders we
    // do not know are acknowledged, because retrying could never succeed.
    const status = await billingService.activateSubscription(
      orderId,
      payment.id,
      request.body,
    );
    if (status === "order_not_found") {
      logger.warn({ event, orderId }, "Razorpay webhook for an unknown order");
    }

    return reply.send({ success: true, status });
  }
}

export const webhookController = new WebhookController();
