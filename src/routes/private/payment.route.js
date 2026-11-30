import express from "express";
import { createPayment, createPaymentIntent } from "../../controllers/payment.controller.js";
import validate from "../../middlewares/validate.middleware.js";
import { authenticate } from "../../middlewares/auth.middleware.js";
import { customer } from "../../middlewares/role.middleware.js";
import { createPaymentValidator } from "../../validations/payment.validator.js";


const router = express.Router();


router.post("/create", authenticate, customer, validate(createPaymentValidator), createPayment);
router.post("/create-intent", authenticate, customer, validate(createPaymentValidator), createPaymentIntent);

export default router;