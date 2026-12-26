import { billingRepository } from "./billing.repository.js";
import { razorpayService } from "./razorpay.service.js";
import { db } from "../../db/client.js";
import { lockUser } from "../../db/locks.js";
import { BadRequestError, NotFoundError } from "../../utils/error.js";
import { calculateExpiryDate } from "./helpers/subscription.helper.js";
import { verifyPaymentSignature } from "./helpers/verify.signature.js";
export class BillingService {
    async getPlans() {
        let plans = await billingRepository.getPlans();
        // Seed default plans if none exist in the database
        if (plans.length === 0) {
            await db.subscriptionPlanConfig.createMany({
                data: [
                    {
                        id: "monthly-premium",
                        name: "Monthly Premium",
                        price: 499,
                        currency: "INR",
                        durationDays: 30,
                        active: true,
                    },
                    {
                        id: "yearly-premium",
                        name: "Yearly Premium",
                        price: 1999,
                        currency: "INR",
                        durationDays: 365,
                        active: true,
                    },
                ],
                skipDuplicates: true,
            });
            plans = await billingRepository.getPlans();
        }
        return plans;
    }
    async getPlanById(id) {
        return billingRepository.getPlanById(id);
    }
    async getSubscriptionByUserId(userId) {
        const subscription = await billingRepository.getUserSubscription(userId);
        if (subscription) {
            // Dynamic expiration check
            if (subscription.status === "ACTIVE" &&
                subscription.expiresAt &&
                subscription.expiresAt < new Date()) {
                await db.subscription.update({
                    where: { id: subscription.id },
                    data: { status: "EXPIRED" },
                });
                subscription.status = "EXPIRED";
            }
        }
        return subscription;
    }
    async createOrder(userId, planId) {
        const plan = await this.getPlanById(planId);
        if (!plan || !plan.active) {
            throw new NotFoundError("Plan not found");
        }
        // Razorpay charges in the smallest currency unit (paise for INR).
        const amountInSubunits = plan.price * 100;
        const razorpayOrder = await razorpayService.createOrder(amountInSubunits, plan.currency, { userId, planId });
        const order = await billingRepository.createOrder({
            userId,
            planId,
            amount: plan.price,
            currency: plan.currency,
            razorpayOrderId: razorpayOrder.id,
        });
        return {
            id: order.id,
            razorpayOrderId: razorpayOrder.id,
            amount: order.amount,
            amountInSubunits,
            currency: order.currency,
            status: order.status,
            plan: {
                id: plan.id,
                name: plan.name,
                price: plan.price,
                durationDays: plan.durationDays,
            },
        };
    }
    /**
     * Marks an order as paid and extends the user's subscription, exactly once
     * per order. Checkout verification and both webhook events all end up here,
     * possibly at the same time and more than once.
     */
    async activateSubscription(razorpayOrderId, paymentId, payload) {
        const order = await billingRepository.findOrderByRazorpayOrderId(razorpayOrderId);
        if (!order) {
            return "order_not_found";
        }
        return db.$transaction(async (tx) => {
            await lockUser(tx, order.userId);
            const claimed = await tx.order.updateMany({
                where: {
                    id: order.id,
                    // A customer can retry a failed payment on the same order.
                    status: { in: ["PENDING", "FAILED"] },
                },
                data: { status: "PAID" },
            });
            if (claimed.count === 0) {
                return "already_processed";
            }
            await tx.payment.create({
                data: {
                    userId: order.userId,
                    orderId: order.id,
                    gateway: "RAZORPAY",
                    gatewayPaymentId: paymentId,
                    amount: order.amount,
                    currency: order.currency,
                    status: "SUCCESS",
                    payload: payload,
                },
            });
            const existingSub = await tx.subscription.findUnique({
                where: { userId: order.userId },
            });
            // Paid time that is still left carries over to the new period.
            const remainingMs = existingSub?.status === "ACTIVE" && existingSub.expiresAt
                ? Math.max(0, existingSub.expiresAt.getTime() - Date.now())
                : 0;
            const expiresAt = new Date(calculateExpiryDate(order.plan.durationDays).getTime() + remainingMs);
            await tx.subscription.upsert({
                where: { userId: order.userId },
                update: { planId: order.planId, status: "ACTIVE", expiresAt },
                create: {
                    userId: order.userId,
                    planId: order.planId,
                    status: "ACTIVE",
                    expiresAt,
                },
            });
            return "activated";
        });
    }
    async verifyPayment(userId, razorpayOrderId, razorpayPaymentId, razorpaySignature) {
        const verified = verifyPaymentSignature(razorpayOrderId, razorpayPaymentId, razorpaySignature);
        if (!verified) {
            throw new BadRequestError("Invalid payment signature");
        }
        const order = await billingRepository.findOrderByRazorpayOrderId(razorpayOrderId);
        if (!order || order.userId !== userId) {
            throw new NotFoundError("Order not found for this user");
        }
        const status = await this.activateSubscription(razorpayOrderId, razorpayPaymentId, {
            verification: "client_direct",
            razorpayOrderId,
            razorpayPaymentId,
            razorpaySignature,
        });
        return { success: true, status };
    }
}
export const billingService = new BillingService();
