import crypto from "crypto";
import { Request, Response } from "express";
import { razorpay } from "../lib/razorpay";
import { prisma } from "../db/db";
import { generateSafeEmail } from "../helpers/email-verification";
import { RedisClient } from "../helpers/redis";
import { asyncHandler } from "../helpers/asyncHandler";
import { ApiResponse, CustomError } from "../helpers/api-contract";

export const createSubscription = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user || !req.user.id || !req.user.email) {
        throw new CustomError(401, "Unauthorized");
    }

    const userId = req.user.id;
    const userEmail = req.user.email;
    const userName = req.user.name || "Notecraft User";

    const user = await prisma.user.findUnique({
        where: { id: userId },
        include: { subscription: true },
    });

    if (user?.subscription?.status === "active") {
        throw new CustomError(400, "You already have an active subscription");
    }

    if (
        user?.subscription &&
        ["pending", "created", "incomplete", "failed"].includes(user.subscription.status)
    ) {
        try {
            await razorpay.subscriptions.cancel(user.subscription.subscriptionId, true);
            await prisma.user.update({
                where: { id: userId },
                data: { isPro: false },
            });
            await RedisClient.del(`user:${userId}`);
            await prisma.subscription.delete({
                where: { subscriptionId: user.subscription.subscriptionId },
            });
        } catch (cancelErr) {
            console.error("Failed to cancel previous subscription", cancelErr);
            throw new CustomError(500, "Cleanup failed. Try again.");
        }
    }

    const customerEmail = generateSafeEmail(userEmail);

    const customer = await razorpay.customers.create({
        email: customerEmail,
        name: userName,
        notes: { userId },
    });

    const subscription = await razorpay.subscriptions.create({
        plan_id: process.env.RAZORPAY_PLAN_ID!,
        customer_notify: 1,
        total_count: 12,
        notes: { userId },
    });

    await prisma.subscription.create({
        data: {
            subscriptionId: subscription.id,
            userId,
            status: "pending",
        },
    });

    res.status(200).json(
        new ApiResponse(200, "Subscription created", {
            subscriptionId: subscription.id,
            customerId: customer.id,
            keyId: process.env.RAZORPAY_KEY_ID,
        })
    );
});

export const cancelSubscription = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user?.id || !req.user?.email) {
        throw new CustomError(401, "Unauthorized");
    }

    const userSubscriptionId = await prisma.subscription.findUnique({
        where: { userId: req.user.id },
        select: { subscriptionId: true },
    });

    if (!userSubscriptionId?.subscriptionId) {
        throw new CustomError(400, "No subscriptions found for user");
    }

    const subscription = await razorpay.subscriptions.fetch(userSubscriptionId.subscriptionId);
    if (!subscription) {
        throw new CustomError(404, "Subscription not found");
    }

    await razorpay.subscriptions.cancel(userSubscriptionId.subscriptionId, 1);
    await prisma.user.update({
        where: { id: req.user.id },
        data: { isPro: false },
    });
    await RedisClient.del(`user:${req.user.id}`);

    res.status(200).json(new ApiResponse(200, "Subscription cancelled successfully"));
});

export const webhook = asyncHandler(async (req: Request, res: Response) => {
    const rawBody = req.body;
    const signature = req.headers["x-razorpay-signature"] as string;

    const expectedSignature = crypto
        .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET as string)
        .update(rawBody)
        .digest("hex");

    if (expectedSignature !== signature) {
        throw new CustomError(400, "Invalid signature");
    }

    const parsedBody = JSON.parse(rawBody.toString());
    const event = parsedBody.event;
    const subscription = parsedBody.payload.subscription.entity;

    if (event === "subscription.activated") {
        if (!subscription.notes?.userId) {
            throw new CustomError(400, "Missing userId");
        }

        await prisma.subscription.update({
            where: { subscriptionId: subscription.id },
            data: {
                status: "active",
                aiCreditsLeft: 100,
                expiryDate: new Date(subscription.current_end * 1000),
                nextBillingDate: new Date(subscription.current_end * 1000),
            },
        });

        await prisma.user.update({
            where: { id: subscription.notes.userId },
            data: { isPro: true },
        });
        await RedisClient.del(`user:${subscription.notes.userId}`);
    }

    if (event === "subscription.cancelled") {
        await razorpay.subscriptions.cancel(subscription.id, 1);
        await prisma.subscription.delete({
            where: { subscriptionId: subscription.id },
        });
    }

    if (event === "payment.failed") {
        await prisma.subscription.delete({
            where: { subscriptionId: subscription.id },
        });
    }

    res.status(200).json(new ApiResponse(200, "Webhook processed"));
});
