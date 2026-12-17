import crypto from "crypto";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { nanoid } from "nanoid";
import { Request, Response } from "express";
import { loginSchema, registerSchema } from "../schemas/index";
import { sendVerificationEmail } from "../helpers/email-verification";
import { prisma } from "../db/db";
import { decodeRefreshToken, generateAccessToken, generateRefreshToken } from "../helpers/generateToken";
import {
    accessTokenOptions,
    refreshTokenOptions,
    clearCookieOptions,
    guestCookieOptions,
} from "../helpers/cookie-options";
import { hashPassword, updateUserPassword } from "../helpers/user.service";
import { RedisClient } from "../helpers/redis";
import { encryptDocumentContent } from "../helpers/encryption";
import { asyncHandler } from "../helpers/asyncHandler";
import { ApiResponse, CustomError } from "../helpers/api-contract";

const getUser = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const cachedUser = await RedisClient.get(`user:${req.user.id}`);
    if (cachedUser) {
        const userObject = JSON.parse(cachedUser);
        const userProfile = {
            ...userObject,
            isGuest: userObject.isGuest ?? false,
            freeAiTrials: userObject.freeAiTrials ?? 0,
            aiCreditsLeft: userObject.subscription?.aiCreditsLeft ?? 0,
            subscriptionStatus: userObject.subscription?.status ?? null,
        };
        res.status(200).json(new ApiResponse(200, "User fetched successfully", userProfile));
        return;
    }

    const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: {
            id: true,
            username: true,
            email: true,
            profileImage: true,
            isGuest: true,
            freeAiTrials: true,
            subscription: {
                select: {
                    status: true,
                    aiCreditsLeft: true,
                },
            },
            isPro: true,
        },
    });

    if (!user) {
        throw new CustomError(404, "User not found");
    }

    await RedisClient.setex(`user:${req.user.id}`, 1800, JSON.stringify(user));

    const userProfile = {
        id: user.id,
        username: user.username,
        email: user.email,
        profileImage: user.profileImage ?? "",
        isPro: user.isPro,
        isGuest: user.isGuest ?? false,
        freeAiTrials: user.freeAiTrials ?? 0,
        aiCreditsLeft: user.subscription?.aiCreditsLeft ?? 0,
        subscriptionStatus: user.subscription?.status ?? null,
    };

    res.status(200).json(new ApiResponse(200, "User fetched successfully", userProfile));
});

const createUser = asyncHandler(async (req: Request, res: Response) => {
    const { username, email, password } = req.body;
    const result = registerSchema.safeParse({ username, email, password });
    if (!result.success) {
        const signupErrors = result.error.format()._errors || [];
        throw new CustomError(
            400,
            signupErrors.length > 0 ? signupErrors.join(", ") : "Invalid fields"
        );
    }

    const existingVerifiedUserByUsername = await prisma.user.findFirst({
        where: { username, isVerified: true },
    });
    if (existingVerifiedUserByUsername) {
        throw new CustomError(400, "username is already taken");
    }

    const existingUserByEmail = await prisma.user.findFirst({ where: { email } });
    const verifyCode = crypto.randomInt(100000, 1000000).toString();
    const hashedPassword = await hashPassword(password);

    let user;
    if (existingUserByEmail) {
        if (existingUserByEmail.isVerified) {
            throw new CustomError(400, "Email already taken");
        }
        user = await prisma.user.update({
            where: { email },
            data: {
                username,
                password: hashedPassword,
                verifyCode,
                verifyCodeExpiry: new Date(Date.now() + 3600000),
                isVerified: true,
            },
            include: {
                subscription: {
                    select: { status: true, aiCreditsLeft: true },
                },
            },
        });
    } else {
        user = await prisma.user.create({
            data: {
                username,
                email,
                password: hashedPassword,
                verifyCode,
                verifyCodeExpiry: new Date(Date.now() + 3600000),
                isVerified: true,
            },
            include: {
                subscription: {
                    select: { status: true, aiCreditsLeft: true },
                },
            },
        });
    }

    // Migrate documents from an active or previously exited guest session
    const existingRefreshToken = req.cookies?.refreshToken;
    const existingGuestCookieId = req.cookies?.guestId as string | undefined;
    let guestIdToMigrate: string | null = existingGuestCookieId || null;

    if (!guestIdToMigrate && existingRefreshToken) {
        try {
            const decoded = decodeRefreshToken(existingRefreshToken);
            if (decoded?.id) {
                guestIdToMigrate = decoded.id;
            }
        } catch {
            // Non-critical guest decode failure
        }
    }

    if (guestIdToMigrate) {
        try {
            const guestUser = await prisma.user.findUnique({
                where: { id: guestIdToMigrate },
                select: { id: true, isGuest: true },
            });
            if (guestUser?.isGuest) {
                await prisma.document.updateMany({
                    where: { userId: guestUser.id },
                    data: { userId: user.id },
                });
                await prisma.user.delete({ where: { id: guestUser.id } }).catch(() => {});
                await RedisClient.del(`user:${guestUser.id}`).catch(() => {});
            }
        } catch (guestMigrateErr) {
            console.warn("Guest session migration non-critical error:", guestMigrateErr);
        }
    }

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);

    await prisma.user.update({
        where: { id: user.id },
        data: { refreshToken },
    });

    void sendVerificationEmail(email, username, verifyCode, "register").catch((err) => {
        console.warn("Async verification email dispatch error:", err);
    });

    const userProfile = {
        id: user.id,
        username: user.username,
        email: user.email,
        profileImage: user.profileImage ?? "",
        isPro: user.isPro,
        isGuest: false,
        freeAiTrials: user.freeAiTrials ?? 10,
        aiCreditsLeft: user.subscription?.aiCreditsLeft ?? 0,
        subscriptionStatus: user.subscription?.status ?? null,
    };

    res
        .status(201)
        .cookie("accessToken", accessToken, accessTokenOptions)
        .cookie("refreshToken", refreshToken, refreshTokenOptions)
        .clearCookie("guestId", clearCookieOptions)
        .json(
            new ApiResponse(201, "User registered and logged in successfully", {
                user: userProfile,
                accessToken,
            })
        );
});

const loginUser = asyncHandler(async (req: Request, res: Response) => {
    const { identifier, password } = req.body;
    const result = loginSchema.safeParse({ identifier, password });
    if (!result.success) {
        const loginErrors = result.error.format()._errors || [];
        throw new CustomError(
            400,
            loginErrors.length > 0 ? loginErrors.join(", ") : "Invalid fields"
        );
    }

    if (!identifier || !password) {
        throw new CustomError(400, "Identifier and password are required");
    }

    const user = await prisma.user.findFirst({
        where: {
            OR: [{ email: identifier }, { username: identifier }],
        },
        include: {
            subscription: {
                select: { status: true, aiCreditsLeft: true },
            },
        },
    });

    if (!user || !user.isVerified) {
        throw new CustomError(401, "Invalid credentials");
    }

    const isPasswordCorrect = await bcrypt.compare(password, user.password);
    if (!isPasswordCorrect) {
        throw new CustomError(401, "Invalid password");
    }

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user);
    await prisma.user.update({
        where: { id: user.id },
        data: { refreshToken },
    });

    const userProfile = {
        id: user.id,
        username: user.username,
        email: user.email,
        profileImage: user.profileImage ?? "",
        isPro: user.isPro,
        isGuest: false,
        freeAiTrials: user.freeAiTrials ?? 10,
        aiCreditsLeft: user.subscription?.aiCreditsLeft ?? 0,
        subscriptionStatus: user.subscription?.status ?? null,
    };

    res
        .status(200)
        .cookie("accessToken", accessToken, accessTokenOptions)
        .cookie("refreshToken", refreshToken, refreshTokenOptions)
        .json(new ApiResponse(200, "Login successful", { user: userProfile, accessToken }));
});

const logoutUser = asyncHandler(async (req: Request, res: Response) => {
    let userId: string | null = req.user?.id || null;

    if (!userId) {
        const token =
            req.cookies?.accessToken ||
            req.header("Authorization")?.replace("Bearer ", "");
        if (token) {
            try {
                const decoded = jwt.decode(token) as { id?: string } | null;
                if (decoded?.id) {
                    userId = decoded.id;
                }
            } catch {
                // Ignore decode errors
            }
        }
    }

    if (!userId && req.cookies?.refreshToken) {
        const decodedRefresh = decodeRefreshToken(req.cookies.refreshToken);
        if (decodedRefresh?.id) {
            userId = decodedRefresh.id;
        }
    }

    if (userId) {
        await prisma.user
            .update({
                where: { id: userId },
                data: { refreshToken: null },
            })
            .catch(() => {});
        await RedisClient.del(`user:${userId}`).catch(() => {});
    }

    res
        .status(200)
        .clearCookie("accessToken", clearCookieOptions)
        .clearCookie("refreshToken", clearCookieOptions)
        .json(new ApiResponse(200, "Logout successful"));
});

const refreshAccessToken = asyncHandler(async (req: Request, res: Response) => {
    const incomingRefreshToken = req.cookies?.refreshToken;

    if (!incomingRefreshToken) {
        throw new CustomError(401, "Unauthorized pls login to generate refreshToken");
    }

    const decodedUser = decodeRefreshToken(incomingRefreshToken);
    if (!decodedUser) {
        res.clearCookie("refreshToken", clearCookieOptions);
        throw new CustomError(401, "Invalid refresh token");
    }

    const user = await prisma.user.findUnique({ where: { id: decodedUser.id } });
    if (!user) {
        res.clearCookie("refreshToken", clearCookieOptions);
        throw new CustomError(401, "User not found");
    }

    if (incomingRefreshToken !== user.refreshToken) {
        res.clearCookie("refreshToken", clearCookieOptions);
        throw new CustomError(401, "Token mismatch, please login again");
    }

    const accessToken = generateAccessToken(user);
    res
        .status(200)
        .cookie("accessToken", accessToken, accessTokenOptions)
        .json(new ApiResponse(200, "Access token refreshed successfully", { accessToken }));
});

const verifyCode = asyncHandler(async (req: Request, res: Response) => {
    const { key } = req.query as { key: "register" | "forgot" };

    switch (key) {
        case "register": {
            const { username, code } = req.body as { username: string; code: string };
            const user = await prisma.user.findFirst({ where: { username, isVerified: false } });
            if (!user) {
                throw new CustomError(400, "No such user");
            }

            const isCodeCorrect = user.verifyCode === code;
            const isCodeValid = new Date(user.verifyCodeExpiry) > new Date();

            if (isCodeCorrect && isCodeValid) {
                const updatedUser = await prisma.user.update({
                    where: { username },
                    data: { isVerified: true },
                    include: {
                        subscription: {
                            select: { status: true, aiCreditsLeft: true },
                        },
                    },
                });

                const accessToken = generateAccessToken(updatedUser);
                const refreshToken = generateRefreshToken(updatedUser);

                await prisma.user.update({
                    where: { id: updatedUser.id },
                    data: { refreshToken },
                });

                const userProfile = {
                    id: updatedUser.id,
                    username: updatedUser.username,
                    email: updatedUser.email,
                    profileImage: updatedUser.profileImage ?? "",
                    isPro: updatedUser.isPro,
                    isGuest: false,
                    freeAiTrials: updatedUser.freeAiTrials ?? 10,
                    aiCreditsLeft: updatedUser.subscription?.aiCreditsLeft ?? 0,
                    subscriptionStatus: updatedUser.subscription?.status ?? null,
                };

                res
                    .status(200)
                    .cookie("accessToken", accessToken, accessTokenOptions)
                    .cookie("refreshToken", refreshToken, refreshTokenOptions)
                    .json(
                        new ApiResponse(200, "code verified successfully and logged in", {
                            user: userProfile,
                            accessToken,
                        })
                    );
                return;
            }

            if (!isCodeCorrect) {
                throw new CustomError(400, "Incorrect code");
            }
            throw new CustomError(400, "code expired pls signup again to get new code");
        }

        case "forgot": {
            const { otp, email } = req.body as { otp: string; email: string };
            const redisOtp = await RedisClient.get(`${email}:otp`);
            if (!redisOtp) {
                throw new CustomError(400, "Otp expired");
            }
            if (otp !== redisOtp) {
                throw new CustomError(400, "Otp is wrong");
            }

            await RedisClient.del(`${email}:otp`);
            const resetToken = nanoid();
            await RedisClient.setex(`reset-token:${resetToken}`, 600, email);

            res.status(200).json(new ApiResponse(200, "Otp verified", { resetToken }));
            return;
        }

        default:
            throw new CustomError(400, "Invalid verification key");
    }
});

const changePassword = asyncHandler(async (req: Request, res: Response) => {
    const { password } = req.body as { password: string };
    const user = req.user;
    if (!user?.id) {
        throw new CustomError(401, "Login to reset");
    }

    const hashedPassword = await hashPassword(password);
    await updateUserPassword({ id: user.id }, hashedPassword);

    res.status(200).json(new ApiResponse(200, "Password changed"));
});

const resetPasswordOtp = asyncHandler(async (req: Request, res: Response) => {
    const { email } = req.body as { email: string };
    if (!email) {
        throw new CustomError(400, "Valid email is required");
    }

    const userWithValidEmail = await prisma.user.findUnique({ where: { email } });
    if (!userWithValidEmail) {
        throw new CustomError(400, "No user with given email");
    }

    const verifyCode = crypto.randomInt(100000, 1000000).toString();
    const emailResponse = await sendVerificationEmail(email, email, verifyCode, "forgotpassword");
    if (!emailResponse.success) {
        throw new CustomError(500, emailResponse.message);
    }

    await RedisClient.setex(`${email}:otp`, 300, verifyCode);
    res.status(200).json(new ApiResponse(200, "Otp sent!!"));
});

const forgotPassword = asyncHandler(async (req: Request, res: Response) => {
    const { newPassword, resetToken } = req.body as { newPassword: string; resetToken: string };
    const redisResetToken = await RedisClient.get(`reset-token:${resetToken}`);

    if (!redisResetToken) {
        throw new CustomError(401, "otp is not verified");
    }

    const hashedPassword = await hashPassword(newPassword);
    await updateUserPassword({ email: redisResetToken }, hashedPassword);
    await RedisClient.del(`reset-token:${resetToken}`);

    res.status(200).json(new ApiResponse(200, "Password changed"));
});

const createGuestUser = asyncHandler(async (req: Request, res: Response) => {
    const existingGuestId = req.cookies?.guestId as string | undefined;

    if (existingGuestId) {
        const existingGuest = await prisma.user.findUnique({
            where: { id: existingGuestId },
            include: {
                subscription: { select: { status: true } },
                documents: {
                    where: { isTrashed: false },
                    orderBy: { createdAt: "desc" },
                    take: 1,
                    select: { id: true },
                },
            },
        });

        if (existingGuest && existingGuest.isGuest) {
            const accessToken = generateAccessToken(existingGuest);
            const refreshToken = generateRefreshToken(existingGuest);

            await prisma.user.update({
                where: { id: existingGuest.id },
                data: { refreshToken },
            });
            await RedisClient.del(`user:${existingGuest.id}`).catch(() => {});

            let docId = existingGuest.documents[0]?.id || "";
            if (!docId) {
                const fallbackDoc = await prisma.document.create({
                    data: {
                        userId: existingGuest.id,
                        title: "Untitled",
                    },
                });
                docId = fallbackDoc.id;
            }

            const userProfile = {
                id: existingGuest.id,
                username: existingGuest.username,
                email: existingGuest.email,
                profileImage: "",
                isPro: false,
                isGuest: true,
                freeAiTrials: existingGuest.freeAiTrials,
                aiCreditsLeft: 0,
                subscriptionStatus: null,
            };

            res
                .status(200)
                .cookie("accessToken", accessToken, accessTokenOptions)
                .cookie("refreshToken", refreshToken, refreshTokenOptions)
                .cookie("guestId", existingGuest.id, guestCookieOptions)
                .json(
                    new ApiResponse(200, "Guest session resumed", {
                        user: userProfile,
                        accessToken,
                        documentId: docId,
                    })
                );
            return;
        }
    }

    const guestId = nanoid(10);
    const username = `guest_${guestId}`;
    const email = `guest_${guestId}@guest.notecraft.app`;
    const dummyPassword = await hashPassword(crypto.randomUUID());

    const guestUser = await prisma.user.create({
        data: {
            username,
            email,
            password: dummyPassword,
            isGuest: true,
            freeAiTrials: 3,
            isVerified: true,
            verifyCode: "",
            verifyCodeExpiry: new Date(Date.now() + 3600000),
        },
        include: {
            subscription: { select: { status: true } },
        },
    });

    const initialDoc = await prisma.document.create({
        data: {
            userId: guestUser.id,
            title: "Welcome to Notecraft (Guest)",
            icon: "🚀",
            content: encryptDocumentContent({
                version: "0.31.2",
                blocks: [
                    {
                        type: "heading",
                        props: { level: 2 },
                        content: "✨ Your Guest Workspace is Ready!",
                    },
                    {
                        type: "paragraph",
                        content:
                            "You're exploring Notecraft in Guest Mode. You have 3 free AI formatting trials to test out.",
                    },
                    {
                        type: "bulletListItem",
                        content:
                            "Create new documents, nested pages, and manage your trash from the sidebar.",
                    },
                    {
                        type: "bulletListItem",
                        content:
                            "Select any text to trigger the AI formatting partner (3 trials remaining).",
                    },
                    {
                        type: "bulletListItem",
                        content:
                            "Sign up for a free account at any time to preserve your documents permanently and unlock 10+ AI credits.",
                    },
                ],
            }) as object,
        },
    });

    const accessToken = generateAccessToken(guestUser);
    const refreshToken = generateRefreshToken(guestUser);

    await prisma.user.update({
        where: { id: guestUser.id },
        data: { refreshToken },
    });

    const userProfile = {
        id: guestUser.id,
        username: guestUser.username,
        email: guestUser.email,
        profileImage: "",
        isPro: false,
        isGuest: true,
        freeAiTrials: 3,
        aiCreditsLeft: 0,
        subscriptionStatus: null,
    };

    res
        .status(200)
        .cookie("accessToken", accessToken, accessTokenOptions)
        .cookie("refreshToken", refreshToken, refreshTokenOptions)
        .cookie("guestId", guestUser.id, guestCookieOptions)
        .json(
            new ApiResponse(200, "Guest session created successfully", {
                user: userProfile,
                accessToken,
                documentId: initialDoc.id,
            })
        );
});

export {
    getUser,
    createUser,
    createGuestUser,
    loginUser,
    logoutUser,
    refreshAccessToken,
    verifyCode,
    resetPasswordOtp,
    changePassword,
    forgotPassword,
};
