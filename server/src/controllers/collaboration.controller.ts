import crypto from "crypto";
import { Request, Response } from "express";
import { prisma } from "../db/db";
import { CreateCollaborationInput } from "../schemas/collaboration";
import { asyncHandler } from "../helpers/asyncHandler";
import { ApiResponse, CustomError } from "../helpers/api-contract";
import { z } from "zod";

const createCollaboration = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user?.id) {
        throw new CustomError(401, "Unauthorized");
    }

    const { documentId, collaborators } = req.body as CreateCollaborationInput;
    const ownerId = req.user.id;

    const normalizedCollaborators = collaborators.map((person) => ({
        email: person.email.trim().toLowerCase(),
        role: person.permission,
    }));

    const uniqueEmails = new Set(normalizedCollaborators.map((person) => person.email));

    if (uniqueEmails.size !== normalizedCollaborators.length) {
        throw new CustomError(400, "Duplicate email addresses are not allowed");
    }

    try {
        const result = await prisma.$transaction(async (tx) => {
            const document = await tx.document.findFirst({
                where: {
                    id: documentId,
                    userId: ownerId,
                    isTrashed: false,
                },
                include: {
                    user: { select: { email: true } },
                },
            });

            if (!document) {
                throw new CustomError(404, "Document not found or access denied");
            }

            const ownerEmail = document.user.email.toLowerCase();
            if (uniqueEmails.has(ownerEmail)) {
                throw new CustomError(400, "Document owner cannot be invited");
            }

            const existingUsers = await tx.user.findMany({
                where: {
                    email: {
                        in: normalizedCollaborators.map((person) => person.email),
                        mode: "insensitive",
                    },
                    isVerified: true,
                    isGuest: false,
                },
                select: { id: true, email: true },
            });

            const existingEmails = new Set(existingUsers.map((user) => user.email.toLowerCase()));
            const invalidEmails = [...uniqueEmails].filter((email) => !existingEmails.has(email));

            if (invalidEmails.length > 0) {
                throw new CustomError(
                    400,
                    `Some invitees are not registered or verified: ${invalidEmails.join(", ")}`
                );
            }

            const preparedInvitations = normalizedCollaborators.map((person) => {
                const token = crypto.randomBytes(32).toString("hex");
                const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

                return {
                    email: person.email,
                    role: person.role,
                    token,
                    tokenHash,
                    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
                };
            });

            const collaboration = await tx.collaboration.create({
                data: {
                    documentId,
                    createdById: ownerId,
                },
            });

            await tx.collaborationInvitation.createMany({
                data: preparedInvitations.map((invitation) => ({
                    collaborationId: collaboration.id,
                    userEmail: invitation.email,
                    tokenHash: invitation.tokenHash,
                    role: invitation.role,
                    invitedById: ownerId,
                    expiresAt: invitation.expiresAt,
                })),
            });

            return {
                collaborationId: collaboration.id,
                invitations: preparedInvitations.map((invitation) => ({
                    email: invitation.email,
                    token: invitation.token,
                })),
            };
        });

        // TODO: Dispatch invitation emails via queue/outbox without logging raw tokens.
        res.status(201).json(
            new ApiResponse(201, "Collaboration created and invitations generated", {
                collaborationId: result.collaborationId,
                invitationCount: result.invitations.length,
            })
        );
    } catch (error: unknown) {
        if (error instanceof CustomError) {
            throw error;
        }
        if (
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            (error as { code: string }).code === "P2002"
        ) {
            throw new CustomError(409, "Collaboration already exists for this document");
        }
        throw error;
    }
});

const acceptCollaboration = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user?.id) {
        throw new CustomError(401, "Unauthorized");
    }

    const { token } = req.body;
    const userId = req.user.id;

    if (typeof token !== "string" || !token.trim()) {
        throw new CustomError(400, "Invitation token is required");
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            email: true,
            isVerified: true,
            isGuest: true,
        },
    });

    if (!user || !user.isVerified || user.isGuest) {
        throw new CustomError(403, "You cannot accept collaboration invitations");
    }

    const result = await prisma.$transaction(async (tx) => {

        const invitation = await tx.collaborationInvitation.findUnique({
            where: { tokenHash },
            select: {
                id: true,
                collaborationId: true,
                userEmail: true,
                role: true,
                status: true,
                expiresAt: true,
                collaboration: {
                    select: {
                        document: {
                            select: { id: true, isTrashed: true },
                        },
                    },
                },
            },
        });

        if (!invitation) {
            throw new CustomError(400, "Invalid invitation link");
        }

        if (
            invitation.userEmail.trim().toLowerCase() !==
            user.email.trim().toLowerCase()
        ) {
            throw new CustomError(403, "This invitation belongs to another email address");
        }

        if (invitation.status !== "PENDING") {
            throw new CustomError(409, "This invitation has already been used or revoked");
        }

        if (invitation.expiresAt <= new Date()) {
            throw new CustomError(410, "This invitation has expired");
        }

        if (invitation.collaboration.document.isTrashed) {
            throw new CustomError(410, "This document is currently unavailable");
        }

        const claimed = await tx.collaborationInvitation.updateMany({
            where: {
                id: invitation.id,
                status: "PENDING",
                expiresAt: { gt: new Date() },
            },
            data: {
                status: "ACCEPTED",
                acceptedAt: new Date(),
            },
        });

        if (claimed.count !== 1) {
            throw new CustomError(409, "This invitation has already been accepted");
        }
        const existingMember = await tx.collaborationMember.findUnique({
            where: {
                collaborationId_userId: {
                    collaborationId: invitation.collaborationId,
                    userId
                }
            },
        });

        if (existingMember) {
            throw new CustomError(409, "This user is already a collaborator");
        }
        await tx.collaborationMember.create({
            data: {
                collaborationId: invitation.collaborationId,
                userId,
                role: invitation.role,
            },
        });

        return {
            collaborationId: invitation.collaborationId,
            documentId: invitation.collaboration.document.id,
            role: invitation.role,
        };
    });

    res.status(200).json(
        new ApiResponse(200, "Invitation accepted successfully", result)
    );
});

const fetchCollaborators = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user?.id) {
        throw new CustomError(401, "Unauthorized");
    }
    const { documentId } = req.params
    const page = Number(req.query.page ?? 1);
    const limit = Number(req.query.limit ?? 10);

    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new CustomError(400, "Invalid pagination parameters")
    }

    const skip = (page - 1) * limit
    const collaboration = await prisma.collaboration.findFirst({
        where: {
            documentId,
            document: {
                userId: req.user.id,
                isTrashed: false
            }
        },
        select: {
            id: true
        }
    });
    if (!collaboration) {
        throw new CustomError(404, "Collaboration not found");
    }
    const [members, total] = await prisma.$transaction([
        prisma.collaborationMember.findMany({
            where: {
                collaborationId: collaboration.id
            },
            select: {
                userId: true,
                createdAt: true,
                role: true,
                user: {
                    select: {
                        username: true,
                        email: true,
                        profileImage: true
                    }
                }
            },
            orderBy: {
                createdAt:"asc",
                userId:"asc"
            },
            skip,
            take: limit
        }),
        prisma.collaborationMember.count({
            where: {
                collaborationId: collaboration.id
            }
        })
    ])
    res.status(200).json(
        new ApiResponse(200, "collaborators fetched!", {
            members,
            pagination: {
                page,
                limit,
                total,
                totalPages: Math.ceil(total / limit)
            }
        })
    );
    return;

})

const deleteCollaborator = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user?.id) {
        throw new CustomError(401, "Unauthorized");
    }
    const { userId: memberId, documentId } = req.params

    const collaboration = await prisma.collaboration.findFirst({
        where: {
            documentId,
            document: {
                isTrashed: false,
                userId: req.user.id
            }
        },
        select: {
            id: true
        }
    })

    if (!collaboration) {
        throw new CustomError(404, "Invalid collaboration")
    }


    const deletedMember = await prisma.collaborationMember.deleteMany({
        where: {
            collaborationId: collaboration.id,
            userId: memberId
        }
    })
    if (deletedMember.count == 0) {
        throw new CustomError(404, "Collaborator not found");
    }
    // TODO: When Hocuspocus is integrated:
    // Disconnect this user's active session from this document's room.
    // Ensure subsequent updates are rejected by server-side authorization.
    res.status(200).json(
        new ApiResponse(200, "Member removed!", null)
    )
})

const updateCollaborationRole = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user?.id) {
        throw new CustomError(401, "Unauthorized");
    }

    const { userId: memberId, documentId } = req.params;
    const { role } = req.body;

    const roleSchema = z.enum(["READER", "EDITOR"]);

    const result = roleSchema.safeParse(
        typeof role === "string" ? role.toUpperCase() : role
    );

    if (!result.success) {
        throw new CustomError(400, "Invalid collaboration role");
    }

    const collaboration = await prisma.collaboration.findFirst({
        where: {
            documentId,
            document: {
                isTrashed: false,
                userId: req.user.id,
            },
        },
        select: {
            id: true,
        },
    });

    if (!collaboration) {
        throw new CustomError(404, "Collaboration not found");
    }
    const member = await prisma.collaborationMember.findFirst({
        where: {
            collaborationId: collaboration.id,
            userId: memberId,
        },
        select: {
            role: true,
        },
    });

    if (!member) {
        throw new CustomError(404, "Collaborator not found");
    }

    if (member.role === result.data) {
        res.status(200).json(
            new ApiResponse(200, "Member already has this role", {
                userId: memberId,
                role: member.role
            }));
        return;
    }

    const updatedPermission = await prisma.collaborationMember.updateMany({
        where: {
            collaborationId: collaboration.id,
            userId: memberId,
        },
        data: {
            role: result.data,
        }
    });
    if (updatedPermission.count != 1) {
        throw new CustomError(404, "Permission already updated");
    }
    return res.status(200).json(
        new ApiResponse(200, "Role updated successfully", updatedPermission)
    );
});

const revokeCollaborationInvitation = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user?.id) {
        throw new CustomError(401, "Unauthorized");
    }

    const { documentId, invitationId } = req.params;

    const collaboration = await prisma.collaboration.findFirst({
        where: {
            documentId,
            document: {
                isTrashed: false,
                userId: req.user.id,
            },
        },
        select: {
            id: true,
        },
    });

    if (!collaboration) {
        throw new CustomError(404, "Collaboration not found");
    }

    const invitation = await prisma.collaborationInvitation.findFirst({
        where: {
            id: invitationId,
            collaborationId: collaboration.id,
        },
        select: {
            id: true,
            status: true,
            expiresAt: true,
        },
    });

    if (!invitation) {
        throw new CustomError(404, "Invitation not found");
    }

    if (invitation.status === "ACCEPTED") {
        throw new CustomError(409, "Invitation has already been accepted");
    }

    if (invitation.status === "REVOKED") {
        throw new CustomError(409, "Invitation has already been revoked");
    }

    if (
        invitation.status === "EXPIRED" ||
        invitation.expiresAt <= new Date()
    ) {
        throw new CustomError(410, "Invitation has expired");
    }

    const revoked = await prisma.collaborationInvitation.updateMany({
        where: {
            id: invitation.id,
            collaborationId: collaboration.id,
            status: "PENDING",
            expiresAt: { gt: new Date() },
        },
        data: {
            status: "REVOKED",
        },
    });

    if (revoked.count !== 1) {
        throw new CustomError(
            409,
            "Invitation could not be revoked because its status has changed"
        );
    }

    return res.status(200).json(
        new ApiResponse(200, "Invitation revoked successfully", null)
    );
});

export {
    createCollaboration,
    acceptCollaboration,
    fetchCollaborators,
    deleteCollaborator,
    updateCollaborationRole,
    revokeCollaborationInvitation
};

