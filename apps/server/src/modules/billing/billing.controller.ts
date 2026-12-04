import type { FastifyReply, FastifyRequest } from "fastify";
import { billingService } from "./billing.service.js";
import { env } from "../../config/env.js";
import { getUserQuotaOverview } from "../usage/usage.service.js";

export class BillingController {
  async getPlans(request: FastifyRequest, reply: FastifyReply) {
    const plans = await billingService.getPlans();
    return reply.status(200).send({
      success: true,
      data: plans,
    });
  }

  async getUsage(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user as { userId: string };
    const usage = await getUserQuotaOverview(user.userId);
    return reply.status(200).send({
      success: true,
      data: usage,
    });
  }

  async getSubscription(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user as {
      userId: string;
    };

    if (!user) {
      return reply.status(401).send({
        success: false,
        message: "Unauthorized",
      });
    }

    const subscription = await billingService.getSubscriptionByUserId(
      user.userId,
    );

    return reply.status(200).send({
      success: true,
      data: subscription,
    });
  }

  async createOrder(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user as {
      userId: string;
    };

    const { planId } = request.body as {
      planId: string;
    };

    if (!planId) {
      return reply.status(400).send({
        success: false,
        message: "planId is required.",
      });
    }

    try {
      const order = await billingService.createOrder(user.userId, planId);

      return reply.status(201).send({
        success: true,
        data: order,
      });
    } catch (err) {
      return reply.status(400).send({
        success: false,
        message:
          err instanceof Error
            ? err.message
            : "Unable to create Razorpay order. Verify RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
      });
    }
  }

  async getConfig(request: FastifyRequest, reply: FastifyReply) {
    return reply.status(200).send({
      success: true,
      data: {
        razorpayKeyId: env.RAZORPAY_KEY_ID,
      },
    });
  }

  async verifyPayment(request: FastifyRequest, reply: FastifyReply) {
    const user = request.user as {
      userId: string;
    };

    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } =
      request.body as {
        razorpayOrderId: string;
        razorpayPaymentId: string;
        razorpaySignature: string;
      };

    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      return reply.status(400).send({
        success: false,
        message: "razorpayOrderId, razorpayPaymentId, and razorpaySignature are required.",
      });
    }

    try {
      const result = await billingService.verifyPayment(
        user.userId,
        razorpayOrderId,
        razorpayPaymentId,
        razorpaySignature,
      );

      return reply.status(200).send(result);
    } catch (err) {
      return reply.status(400).send({
        success: false,
        message: err instanceof Error ? err.message : "Payment verification failed",
      });
    }
  }
}

export const billingController = new BillingController();
