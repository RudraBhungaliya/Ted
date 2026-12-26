import type { FastifyReply, FastifyRequest } from "fastify";
import { billingService } from "./billing.service.js";
import { env } from "../../config/env.js";
import {
  isRazorpayConfigured,
  isRazorpayTestMode,
} from "../../config/razorpay.js";
import { validateSchema } from "../../utils/validate.js";
import {
  createOrderSchema,
  verifyPaymentSchema,
} from "./validators/create-order.validator.js";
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
    const { planId } = validateSchema(createOrderSchema, request.body);
    const order = await billingService.createOrder(request.user!.userId, planId);

    return reply.status(201).send({
      success: true,
      data: order,
    });
  }

  async getConfig(request: FastifyRequest, reply: FastifyReply) {
    const configured = isRazorpayConfigured();

    return reply.status(200).send({
      success: true,
      data: {
        configured,
        testMode: configured && isRazorpayTestMode(),
        razorpayKeyId: configured ? env.RAZORPAY_KEY_ID : null,
      },
    });
  }

  async verifyPayment(request: FastifyRequest, reply: FastifyReply) {
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } =
      validateSchema(verifyPaymentSchema, request.body);

    const result = await billingService.verifyPayment(
      request.user!.userId,
      razorpayOrderId,
      razorpayPaymentId,
      razorpaySignature,
    );

    return reply.status(200).send(result);
  }
}

export const billingController = new BillingController();
