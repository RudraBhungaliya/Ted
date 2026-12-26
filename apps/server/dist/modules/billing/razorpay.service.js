import { getRazorpay } from "../../config/razorpay.js";
import { AppError, BadGatewayError } from "../../utils/error.js";
export class RazorpayService {
    async createOrder(amountInSubunits, currency, notes) {
        try {
            return await getRazorpay().orders.create({
                amount: amountInSubunits,
                currency,
                notes,
            });
        }
        catch (err) {
            if (err instanceof AppError)
                throw err;
            // The SDK rejects with a plain object, not an Error.
            const { statusCode, error } = err;
            throw new BadGatewayError(statusCode === 401
                ? "Razorpay rejected the API keys. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in apps/server/.env."
                : `Razorpay could not create the order: ${error?.description ?? "please try again."}`);
        }
    }
}
export const razorpayService = new RazorpayService();
