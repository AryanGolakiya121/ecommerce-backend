import mongoose from "mongoose";
import Payment from "../models/Payment.js";
import {
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
} from "../constants/enums.js";
import Order from "../models/Order.js";
import ApiError from "../utils/ApiError.js";
import ApiResponse from "../utils/ApiResponse.js";
import stripe from "../utils/stripe.js";
import env from "../config/env.js";
import StripeWebhookEvent from "../models/StripeWebhookEvent.js";

export const createPayment = async (req, res, next) => {
  try {
    const { orderId } = req.body;
    const userId = req.user._id;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      throw new ApiError(400, "Order id is not a valid id");
    }
    const order = await Order.findOne({
      _id: orderId,
      userId,
    });

    if (!order) {
      throw new ApiError(404, "Order not found");
    }

    if (order.orderStatus === OrderStatus.CANCELLED) {
      throw new ApiError(400, "Cannot make payment for a cancelled order");
    }

    if (order.paymentStatus === PaymentStatus.PAID) {
      throw new ApiError(400, "Order payment is already completed");
    }

    const existingPayment = await Payment.findOne({
      orderId,
      paymentStatus: PaymentStatus.PENDING,
    });

    if (existingPayment) {
      return ApiResponse(
        res,
        200,
        "Pending payment already exists",
        existingPayment,
      );
    }

    const payment = await Payment.create({
      orderId: order._id,
      userId,
      paymentMethod: order.paymentMethod,
      paymentStatus: PaymentStatus.PENDING,
      amount: order.grandTotal,
      currency: "INR",
    });

    return ApiResponse(res, 200, "Payment created successfully", payment);
  } catch (error) {
    console.log("Error while creating payment:", error);
    next(error);
  }
};

export const createPaymentIntent = async (req, res, next) => {
  try {
    const { orderId } = req.body;
    const userId = req.user._id;

    if (!mongoose.Types.ObjectId.isValid(orderId)) {
      throw new ApiError(400, "Order id is not a valid id");
    }
    const order = await Order.findOne({
      _id: orderId,
      userId,
    });

    if (!order) {
      throw new ApiError(404, "Order not found");
    }

    if (order.orderStatus === OrderStatus.CANCELLED) {
      throw new ApiError(400, "Cannot make payment for a cancelled order");
    }

    if (order.paymentStatus === PaymentStatus.PAID) {
      throw new ApiError(400, "Order payment is already completed");
    }

    if (order.paymentMethod === PaymentMethod.COD) {
      throw new ApiError(400, "Stripe payment is not required for COD orders");
    }

    let payment = await Payment.findOne({
      orderId: order._id,
      paymentStatus: PaymentStatus.PENDING,
    });

    if (!payment) {
      payment = await Payment.create({
        orderId: order._id,
        userId,
        paymentMethod: order.paymentMethod,
        paymentStatus: PaymentStatus.PENDING,
        amount: order.grandTotal,
        currency: "INR",
        gateway: "stripe",
      });
    }

    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(order.grandTotal * 100), // Stripe expects the amount in the smallest currency unit.
      currency: "INR",
      metadata: {
        orderId: order._id.toString(),
        paymentId: payment._id.toString(),
        userId: userId.toString(),
      },
    });

    // Only for backend testing purpose
    // const paymentIntent = await stripe.paymentIntents.create(
    //   {
    //     amount: Math.round(payment.amount * 100),
    //     currency: payment.currency.toLowerCase(),

    //     automatic_payment_methods: {
    //       enabled: true,
    //       allow_redirects: "never",
    //     },

    //     metadata: {
    //       orderId: order._id.toString(),
    //       paymentId: payment._id.toString(),
    //       userId: req.user._id.toString(),
    //     },
    //   },
    //   {
    //     idempotencyKey: `payment-${payment._id}`,
    //   }
    // );

    ((payment.gatewayPaymentId = paymentIntent.id),
      (payment.gateway = "stripe"));

    await payment.save();

    const data = {
      paymentId: payment._id,
      paymentIntentId: paymentIntent.id,
      clientSecret: paymentIntent.client_secret,
      amount: order.grandTotal,
      currency: "INR",
    };
    return ApiResponse(
      res,
      200,
      "Stripe payment intent created successfully",
      data,
    );
  } catch (error) {
    console.log("Error while creating Stripe payment intent:", error);
    next(error);
  }
};
export const handleStripeWebhookWithMongoDbTransaction = async (
  req,
  res,
  next,
) => {
  let event;
  // 1. Verify the webhook signature using the raw request body.
  try {
    const signature = req.headers["stripe-signature"];

    if (!signature || !env.stripeWebhookSecret) {
      return res.status(400).send("Missing Stripe webhook signature or secret");
    }

    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      env.stripeWebhookSecret,
    );
  } catch (error) {
    console.log("Stripe webhook signature verification failed:", error.message);
    return res.status(400).send;
  }

  // 2. Ignore event types that this endpoint does not handle.
  const supportedEvents = [
    "payment_intent.succeeded",
    "payment_intent.payment_failed",
  ];

  if (!supportedEvents.includes(event.type)) {
    return res.sendStatus(200);
  }
  const paymentIntent = event.data.object;
  const metadata = paymentIntent.metadata ?? {};

  // 3. Validate metadata required to identify our payment attempt
  if (!metadata.paymentId || !metadata.orderId || !metadata.userId) {
    console.error("Stripe event is missing required metadata:", event.id);
    return res.status(400).send("Required payment metadata is missing");
  }

  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      // The unique eventId prevents duplicate processing.
      await StripeWebhookEvent.create(
        [
          {
            eventId: event.id,
            eventType: event.type,
          },
        ],
        { session },
      );

      const payment = await Payment.findOne({
        _id: metadata.paymentId,
        orderId: metadata.orderId,
        userId: metadata.userId,
        gateway: "stripe",
        gatewayPaymentId: paymentIntent.id,
      }).session(session);

      if (!payment) {
        throw new Error(
          `Payment record not found for Stripe event ${event.id}`,
        );
      }

      const order = await Order.findOne({
        _id: payment.orderId,
        userId: payment.userId,
      }).session(session);

      if (!order) {
        throw new Error(`Order not found for payment ${payment._id}`);
      }
      // Stripe amounts are in the smallest currency unit:
      // INR 2,600 = 260,000 paise.
      const expectedAmount = Math.round(payment.amount * 100);

      if (
        paymentIntent.amount !== expectedAmount ||
        paymentIntent.currency.toLowerCase() !== payment.currency.toLowerCase()
      ) {
        throw new Error(
          `Amount or currency mismatch for payment ${payment._id}`,
        );
      }
      if (event.type === "payment_intent.succeeded") {
        // A verified successful payment is authoritative.
        // Do not let a later failed event undo it.
        if (payment.paymentStatus !== PaymentStatus.PAID) {
          payment.paymentStatus = PaymentStatus.PAID;
          payment.paidAt = new Date();
          payment.failureReason = null;
          await payment.save({ session });
        }

        if (order.paymentStatus !== PaymentStatus.PAID) {
          // Do not reopen an order that was already cancelled.
          if (order.orderStatus === OrderStatus.CANCELLED) {
            payment.metadata = {
              ...(payment.metadata?.toObject?.() ?? payment.metadata ?? {}),
              refundRequired: true,
              refundReason: "Payment succeeded after order cancellation",
            };
            await payment.save({ session });
            console.log(
              "Payment succeeded after order cancellation; refund review required:",
              order._id.toString(),
            );
          } else {
            order.paymentStatus = PaymentStatus.PAID;
            if (order.orderStatus === OrderStatus.PENDING) {
              order.orderStatus = OrderStatus.CONFIRMED;
            }
            await order.save({ session });
          }
        } else {
          // Another payment attempt may already have paid this order.
          // Flag this successful charge for reconciliation/refund review.
          const anotherPaidPayment = await Payment.findOne({
            _id: { $ne: payment._id },
            orderId: order._id,
            paymentStatus: PaymentStatus.PAID,
          }).session(session);

          if (anotherPaidPayment) {
            payment.metadata = {
              ...(payment.metadata?.toObject?.() ?? payment.metadata ?? {}),
              refundRequired: true,
              refundReason: "Multiple successful payments for one order",
            };
            await payment.save({ session });

            console.log(
              "Multiple successful payments detected; refund review required:",
              order._id.toString(),
            );
          }
        }
      }

      if (event.type === "payment_intent.payment_failed") {
        // Ignore a delayed failure event if this attempt is already paid.
        if (payment.paymentStatus !== PaymentStatus.PAID) {
          payment.paymentStatus = PaymentStatus.FAILED;
          payment.failedAt = new Date();
          payment.failureReason =
            paymentIntent.last_payment_error?.message ?? "Payment failed";

          await payment.save({ session });

          // Don't mark the order failed if another attempt is still pending.
          const pendingPayment = await Payment.findOne({
            orderId: order._id,
            paymentStatus: PaymentStatus.PENDING,
            _id: { $ne: payment._id },
          }).session(session);

          if (
            !pendingPayment &&
            order.paymentStatus !== PaymentStatus.PAID &&
            order.paymentStatus !== PaymentStatus.REFUNDED &&
            order.orderStatus !== OrderStatus.CANCELLED
          ) {
            order.paymentStatus = PaymentStatus.FAILED;
            await order.save({ session });
          }
        }
      }
      // Mark the event processed in the same transaction as the updates.

      await StripeWebhookEvent.updateOne(
        { eventId: event.id },
        { $set: { processedAt: new Date() } },
        { session },
      );
    });
    return res.sendStatus(200);

    // if (event.type === "payment_intent.succeeded") {
    //     const paymentIntent = event.data.object;

    //     const payment = await Payment.findOne({
    //         _id: paymentIntent.metadata.paymentId,
    //         orderId: paymentIntent.metadata.orderId,
    //         gatewayPaymentId: paymentIntent.id,
    //         gateway: "stripe"
    //     });

    //     if (!payment) {
    //         console.error("Payment record not found for Stripe PaymentIntent:", paymentIntent.id);
    //         return res.sendStatus(200);
    //     }
    //     if (payment.paymentStatus !== PaymentStatus.PAID) {
    //         const order = await Order.findById(payment.order);

    //         if (!order) {
    //             console.error("Order not found for payment:", payment._id);
    //             return res.sendStatus(200);
    //         }

    //         if (order.paymentStatus === PaymentStatus.REFUNDED) {
    //             console.error("Payment succeeded for an already-refunded order:", order._id);
    //             return res.sendStatus(200);
    //         }
    //         payment.paymentStatus = PaymentStatus.PAID;
    //         payment.paidAt = new Date();

    //         await payment.save();

    //         order.paymentStatus = PaymentStatus.PAID;
    //         await order.save();
    //     }
    // }

    // if (event.type === "payment_intent.payment_failed") {
    //     const paymentIntent = event.data.object;

    //     const payment = await Payment.findOne({
    //         _id: paymentIntent.metadata.paymentId,
    //         orderId: paymentIntent.metadata.orderId,
    //         gatewayPaymentId: paymentIntent.id,
    //         gateway: "stripe"
    //     })

    //     if (payment && payment.paymentStatus === PaymentStatus.FAILED) {
    //         payment.paymentStatus = PaymentStatus.FAILED;
    //         payment.failedAt = new Date();
    //         payment.failureReason = paymentIntent.last_payment_error?.message ?? "Payment failed";

    //         await payment.save();

    //         const order = await Order.findById(payment.orderId);

    //         if (order && order.paymentStatus === PaymentStatus.PENDING) {
    //             order.paymentStatus = PaymentStatus.FAILED;
    //             await order.save();
    //         }
    //     }
    // }
    // return res.sendStatus(200);
  } catch (error) {
    // Stripe may send the event again after a processing failure.
    // A duplicate that was already committed is safe to acknowledge.
    console.log("Error processing Stripe webhook:", error);
    if (error?.code === 11000) {
      const existingEvent = await StripeWebhookEvent.findOne({
        eventId: event.id,
      }).catch(() => null);

      if (existingEvent?.processedAt) {
        return res.sendStatus(200);
      }
    }

    console.error("Stripe webhook processing failed:", {
      eventId: event.id,
      eventType: event.type,
      error: error.message,
    });

    // Return a failure so stripe can retry the event.
    return res.sendStatus(500);
  } finally {
    await session.endSession();
  }
};

export const handleStripeWebhook = async (req, res) => {
  let event;
  
  // Step 1: Verify Stripe's signature using the raw request body.
  try {
    const signature = req.headers["stripe-signature"];

    if (!signature || !env.stripeWebhookSecret) {
      return res.status(400).send("Missing webhook signature or secret");
    }

    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      env.stripeWebhookSecret,
    );
  } catch (error) {
    console.error("Stripe signature verification failed:", error.message);
    return res.status(400).send("Invalid Stripe webhook signature");
  }

  // Step 2: Ignore event types this endpoint does not handle.
  const supportedEvents = [
    "payment_intent.succeeded",
    "payment_intent.payment_failed",
  ];

  if (!supportedEvents.includes(event.type)) {
    return res.sendStatus(200);
  }

  const paymentIntent = event.data.object;
  const metadata = paymentIntent.metadata ?? {};

  if (!metadata.paymentId || !metadata.orderId || !metadata.userId) {
    console.error("Required Stripe metadata is missing:", event.id);
    return res.status(400).send("Required payment metadata is missing");
  }

  try {
    // Step 3: Check whether this event was already processed.
    const existingEvent = await StripeWebhookEvent.findOne({
      eventId: event.id,
    });

    if (existingEvent?.processedAt) {
      return res.sendStatus(200);
    }

    // Step 4: Find the exact payment attempt.
    const payment = await Payment.findOne({
      _id: metadata.paymentId,
      orderId: metadata.orderId,
      userId: metadata.userId,
      gateway: "stripe",
      gatewayPaymentId: paymentIntent.id,
    });

    if (!payment) {
      console.error("Payment record not found:", {
        eventId: event.id,
        paymentIntentId: paymentIntent.id,
      });

      // Return a failure so Stripe can retry after the issue is fixed.
      return res.sendStatus(500);
    }

    const order = await Order.findOne({
      _id: payment.orderId,
      userId: payment.userId,
    });

    if (!order) {
      console.error("Order not found for payment:", payment._id);
      return res.sendStatus(500);
    }

    // Step 5: Verify the expected amount and currency.
    const expectedAmount = Math.round(payment.amount * 100);

    if (
      paymentIntent.amount !== expectedAmount ||
      paymentIntent.currency.toLowerCase() !== payment.currency.toLowerCase()
    ) {
      console.error("Stripe amount or currency mismatch:", {
        eventId: event.id,
        paymentId: payment._id,
      });

      return res.status(400).send("Payment amount or currency mismatch");
    }

    // Step 6: Update the payment and order.
    if (event.type === "payment_intent.succeeded") {
      if (payment.paymentStatus !== PaymentStatus.PAID) {
        payment.paymentStatus = PaymentStatus.PAID;
        payment.paidAt = new Date();
        payment.failureReason = null;

        await payment.save();
      }

      if (order.orderStatus === OrderStatus.CANCELLED) {
        // Do not reopen a cancelled order.
        // A separate refund/reconciliation process is required.
        payment.metadata = {
          ...(payment.metadata?.toObject?.() ?? payment.metadata ?? {}),
          refundRequired: true,
          refundReason: "Payment succeeded after order cancellation",
        };

        await payment.save();

        console.error("Successful payment for cancelled order requires refund review:",order._id.toString(),);
      } else if (order.paymentStatus !== PaymentStatus.PAID) {
        order.paymentStatus = PaymentStatus.PAID;

        if (order.orderStatus === OrderStatus.PENDING) {
          order.orderStatus = OrderStatus.CONFIRMED;
        }

        await order.save();
      }
    }

    if (event.type === "payment_intent.payment_failed") {
      // Never let a failed event overwrite a successful payment.
      if (payment.paymentStatus !== PaymentStatus.PAID) {
        
        payment.paymentStatus = PaymentStatus.FAILED;
        payment.failedAt = new Date();
        payment.failureReason = paymentIntent.last_payment_error?.message ?? "Payment failed";

        await payment.save();

        // Another payment attempt may still be pending.
        const pendingPayment = await Payment.findOne({
          orderId: order._id,
          paymentStatus: PaymentStatus.PENDING,
          _id: { $ne: payment._id },
        });

        if (
          !pendingPayment &&
          order.paymentStatus !== PaymentStatus.PAID &&
          order.paymentStatus !== PaymentStatus.REFUNDED &&
          order.orderStatus !== OrderStatus.CANCELLED
        ) {
          order.paymentStatus = PaymentStatus.FAILED;
          await order.save();
        }
      }
    }

    // Step 7: Mark the event as processed only after updates succeed.
    // Use the unique eventId index to prevent duplicate event records.
    try {
      await StripeWebhookEvent.create({
        eventId: event.id,
        eventType: event.type,
        processedAt: new Date(),
      });
    } catch (error) {
      if (error.code !== 11000) {
        throw error;
      }

      // Another request may have created this event concurrently.
      // The payment/order operations above are designed to be repeatable.
    }

    return res.sendStatus(200);
  } catch (error) {
    console.error("Stripe webhook processing failed:", {
      eventId: event.id,
      eventType: event.type,
      message: error.message,
    });

    return res.sendStatus(500);
  }
};