import { db } from "../../db/client.js";
export class BillingRepository {
    async getPlans() {
        return db.subscriptionPlanConfig.findMany({
            where: {
                active: true,
            },
            orderBy: {
                price: "asc",
            },
        });
    }
    async getPlanById(planId) {
        return db.subscriptionPlanConfig.findUnique({
            where: {
                id: planId,
            },
        });
    }
    async createOrder(data) {
        return db.order.create({
            data,
        });
    }
    async findOrderById(orderId) {
        return db.order.findUnique({
            where: {
                id: orderId,
            },
        });
    }
    async findOrderByRazorpayOrderId(razorpayOrderId) {
        return db.order.findUnique({
            where: {
                razorpayOrderId,
            },
            include: {
                plan: true,
            },
        });
    }
    async hasActiveSubscription(userId) {
        const subscription = await db.subscription.findUnique({
            where: {
                userId,
            },
            include: {
                plan: true,
            },
        });
        if (!subscription) {
            return false;
        }
        if (subscription.status !== "ACTIVE") {
            return false;
        }
        if (subscription.expiresAt &&
            subscription.expiresAt < new Date()) {
            return false;
        }
        return true;
    }
    async getUserSubscription(userId) {
        return db.subscription.findUnique({
            where: {
                userId,
            },
            include: {
                plan: true,
            },
        });
    }
}
export const billingRepository = new BillingRepository();
