import Joi from "joi";
import mongoose from "mongoose";
import { PaymentMethod, PaymentStatus } from "../constants/enums.js";

const objectId = Joi.string().custom((value, helpers) => {
    if(!mongoose.Types.ObjectId.isValid(value)) {
        return helpers.error("any.invalid");
    }
    return value;
}, "MongoDB ObjectID validation");

export const createPaymentValidator = Joi.object({
    orderId: Joi.string()
        .trim()
        .required(),
    // paymentMethod: Joi.string()
    //     .valid(...Object.values(PaymentMethod))
    //     .required(),
    // amount: Joi.number()
    //     .positive()
    //     .required(),
    // currency: Joi.string()
    //     .trim()
    //     .uppercase()
    //     .default("INR")
});

export const getPaymentDetailsValidator = Joi.object({
    orderId: Joi.string()
        .trim()
        .required(),
});

export const updatePaymentStatusValidator = Joi.object({
    paymentId: Joi.string()
        .trim()
        .required(),

    status: Joi.string()
        .valid(...Object.values(PaymentStatus))
        .required(),

    note: Joi.string()
        .trim()
        .max(300)
        .allow(null, "")
        .default(null)
});