import mongoose from "mongoose";
import { PaymentMethod, PaymentStatus } from "../constants/enums.js";

const paymentSchema = new mongoose.Schema(
    {
        orderId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Order",
            required: true,
            index: true
        },
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true
        },
        paymentMethod: {
            type: String,
            enum: Object.values(PaymentMethod),
            required: true
        },
        paymentStatus: {
            type: String,
            enum: Object.values(PaymentStatus),
            default: PaymentStatus.PENDING,
            index: true
        },
        amount: {
            type: Number,
            required: true,
            min: 0
        },
        currency: {
            type: String,
            default: "INR",
            uppercase: true,
            trim: true
        },
        transactionId: {
            type: String,
            default: null,
            trim: true,
            index: true
        },
        gateway: {  // Stripe, Razorpay, etc.
            type: String,
            default: null,
            trim: true
        },
        gatewayPaymentId: {
            type: String,
            default: null,
            trim: true,
            index: true
        },
        gatewayOrderId: {
            type: String,
            default: null,
            trim: true,
            index: true
        },
        paidAt: {
            type: Date,
            default: null
        },
        failedAt: {
            type: Date,
            default: null
        },
        refundedAt: {
            type: Date,
            default: null
        },
        failureReason: {
            type: String,
            default: null,
            trim: true
        },
        refundAmount: {
            type: Number,
            default: 0,
            min: 0
        },
        metadata: {
            type: mongoose.Schema.Types.Mixed,
            default: {}
        }
    },
    {
        timestamps: true
    }
);

const Payment = mongoose.model("Payment", paymentSchema);

export default Payment;