import Stripe from "stripe";
import env from "../config/env.js";

const stripe = new Stripe(env.stripeSecretKey);

export default stripe;