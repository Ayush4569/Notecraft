import { Request, Response } from "express";
import Groq from "groq-sdk";
import { prisma } from "../db/db";
import { promptSchema } from "../schemas/index";
import { RedisClient } from "../helpers/redis";
import { asyncHandler } from "../helpers/asyncHandler";
import { ApiResponse, CustomError } from "../helpers/api-contract";

const groq = new Groq({
    apiKey: process.env.GROK_API_KEY ?? "",
});

const formatTextWithAi = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const user = await prisma.user.findFirst({
        where: { id: req.user.id },
        select: {
            freeAiTrials: true,
            isPro: true,
            isGuest: true,
            subscription: {
                select: { aiCreditsLeft: true },
            },
        },
    });

    if (!user) {
        throw new CustomError(404, "User not found");
    }

    if (user.isGuest) {
        if (user.freeAiTrials <= 0) {
            throw new CustomError(
                403,
                "You have used all 3 guest AI formatting trials. Please sign up or log in to get more trials."
            );
        }
    } else if (user.isPro && user.subscription?.aiCreditsLeft) {
        if (user.subscription.aiCreditsLeft <= 0 && user.freeAiTrials <= 0) {
            throw new CustomError(403, "You have no AI credits left");
        }
    } else if (user.freeAiTrials <= 0) {
        throw new CustomError(403, "You have no free AI trials left");
    }

    const parsed = promptSchema.safeParse(req.body);
    if (!parsed.success) {
        throw new CustomError(400, "Invalid prompt");
    }

    const { selectedText } = parsed.data;
    if (selectedText.length > 1000) {
        throw new CustomError(400, "Selected text is too long");
    }

    const aiResponse = await groq.chat.completions.create({
        model: "openai/gpt-oss-120b",
        messages: [
            {
                role: "system",
                content:
                    "You are a text editor AI. Only return the corrected version of the input text. Do not include any explanations, notes, or commentary. Return only the improved text and nothing else.",
            },
            {
                role: "user",
                content: selectedText,
            },
        ],
        temperature: 0.2,
    });

    const formattedText = aiResponse.choices[0]?.message?.content || "";
    let remainingTrials: number | undefined;
    let remainingProCredits: number | undefined;

    if (user.isPro) {
        const updatedSub = await prisma.subscription.update({
            where: {
                userId: req.user.id,
                aiCreditsLeft: { gt: 0 },
            },
            data: {
                aiCreditsLeft: { decrement: 1 },
            },
            select: { aiCreditsLeft: true },
        });
        remainingProCredits = updatedSub.aiCreditsLeft;
    } else {
        const updatedUser = await prisma.user.update({
            where: {
                id: req.user.id,
                freeAiTrials: { gt: 0 },
            },
            data: {
                freeAiTrials: { decrement: 1 },
            },
            select: { freeAiTrials: true },
        });
        remainingTrials = updatedUser.freeAiTrials;
    }

    await RedisClient.del(`user:${req.user.id}`).catch(() => {});

    res.status(200).json(
        new ApiResponse(200, formattedText, {
            formattedText,
            freeAiTrials: remainingTrials,
            aiCreditsLeft: remainingProCredits,
        })
    );
});

export { formatTextWithAi };
