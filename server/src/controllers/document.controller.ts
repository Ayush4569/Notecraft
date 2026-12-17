import { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { generateSignedUrl, deleteObject } from "../helpers/uploadthing.service";
import { applyOperationRecursively } from "../helpers/recursive-delete";
import { docIdSchema } from "../schemas/index";
import { prisma } from "../db/db";
import { RedisClient } from "../helpers/redis";
import { encryptDocumentContent, decryptDocumentContent } from "../helpers/encryption";
import { asyncHandler } from "../helpers/asyncHandler";
import { ApiResponse, CustomError } from "../helpers/api-contract";

const withDecryptedContent = <T extends { content?: unknown }>(doc: T): T => ({
    ...doc,
    content: decryptDocumentContent(doc.content),
});

const getAllDocuments = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const isUserDocsCached = await RedisClient.get(`user:docs:${req.user.id}`);
    if (isUserDocsCached) {
        const cachedNotes = JSON.parse(isUserDocsCached);
        res.status(200).json(new ApiResponse(200, "Notes fetched", cachedNotes));
        return;
    }

    const userNotes = await prisma.document.findMany({
        where: {
            userId: req.user.id,
            isTrashed: false,
        },
        select: {
            id: true,
            title: true,
            parentId: true,
            icon: true,
        },
        orderBy: { createdAt: "desc" },
    });

    await RedisClient.setex(`user:docs:${req.user.id}`, 300, JSON.stringify(userNotes));
    res.status(200).json(new ApiResponse(200, "Notes fetched", userNotes));
});

const getDocumentById = asyncHandler(async (req: Request, res: Response) => {
    const docId = req.params.id;
    const result = docIdSchema.safeParse(docId);
    if (!docId || !result.success) {
        throw new CustomError(400, "Invalid document id");
    }

    const token =
        req.cookies?.accessToken ||
        req.header("Authorization")?.replace("Bearer ", "");
    let user: { id: string } | null = null;
    if (token) {
        try {
            user = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET as string) as { id: string };
        } catch {
            // Optional auth for published documents
        }
    }

    const isCached = await RedisClient.get(`user:doc:${docId}`);
    if (isCached) {
        const cachedDoc = JSON.parse(isCached);
        const isOwner = user && cachedDoc.userId === user.id;
        if (!isOwner && !cachedDoc.isPublished) {
            throw new CustomError(401, "Unauthorized");
        }
        res.status(200).json(new ApiResponse(200, "Page fetched", withDecryptedContent(cachedDoc)));
        return;
    }

    const document = await prisma.document.findUnique({ where: { id: docId } });
    if (!document) {
        throw new CustomError(404, "No such page exist");
    }

    const isOwner = user && document.userId === user.id;
    if (!isOwner && !document.isPublished) {
        throw new CustomError(401, "Unauthorized");
    }

    if (document.coverImage) {
        const coverUrl = await generateSignedUrl(document.coverImage);
        const docWithCover = { ...document, tempImageUrl: coverUrl };
        await RedisClient.setex(`user:doc:${docId}`, 300, JSON.stringify(docWithCover));
        res.status(200).json(new ApiResponse(200, "Page fetched", withDecryptedContent(docWithCover)));
        return;
    }

    await RedisClient.setex(`user:doc:${docId}`, 300, JSON.stringify(document));
    res.status(200).json(new ApiResponse(200, "Page fetched", withDecryptedContent(document)));
});

const getPublisedDocument = asyncHandler(async (req: Request, res: Response) => {
    const docId = req.params.id;
    const result = docIdSchema.safeParse(docId);
    if (!docId || !result.success) {
        throw new CustomError(400, "Invalid document id");
    }

    const isCached = await RedisClient.get(`user:doc:${docId}`);
    if (isCached) {
        const cachedDoc = JSON.parse(isCached);
        if (!cachedDoc.isPublished) {
            throw new CustomError(401, "Unauthorized");
        }
        res.status(200).json(new ApiResponse(200, "Page fetched", withDecryptedContent(cachedDoc)));
        return;
    }

    const document = await prisma.document.findUnique({ where: { id: docId } });
    if (!document) {
        throw new CustomError(404, "No such page exist");
    }
    if (!document.isPublished) {
        throw new CustomError(401, "Unauthorized");
    }

    if (document.coverImage) {
        const coverUrl = await generateSignedUrl(document.coverImage);
        const docWithCover = { ...document, tempImageUrl: coverUrl };
        await RedisClient.setex(`user:doc:${docId}`, 300, JSON.stringify(docWithCover));
        res.status(200).json(new ApiResponse(200, "Page fetched", withDecryptedContent(docWithCover)));
        return;
    }

    await RedisClient.setex(`user:doc:${docId}`, 300, JSON.stringify(document));
    res.status(200).json(new ApiResponse(200, "Page fetched", withDecryptedContent(document)));
});

const getTrashedDocuments = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const isCached = await RedisClient.get(`docs:trashed:${req.user.id}`);
    if (isCached) {
        const parsedNotes = JSON.parse(isCached);
        res.status(200).json(new ApiResponse(200, "Trashed notes fetched", parsedNotes));
        return;
    }

    const trashedNotes = await prisma.document.findMany({
        where: {
            userId: req.user.id,
            isTrashed: true,
        },
        select: {
            id: true,
            title: true,
            parentId: true,
            icon: true,
        },
        orderBy: { createdAt: "desc" },
    });

    await RedisClient.setex(`docs:trashed:${req.user.id}`, 300, JSON.stringify(trashedNotes));
    res.status(200).json(new ApiResponse(200, "Trashed notes fetched", trashedNotes));
});

const createDocument = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const { title, parentId } = req.body;
    const createdNote = await prisma.document.create({
        data: {
            title,
            userId: req.user.id,
            parentId: parentId ?? null,
        },
    });

    await RedisClient.del(`user:docs:${req.user.id}`);
    res.status(200).json(new ApiResponse(200, "Note created", createdNote));
});

const updateDocument = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const docId = req.params.id;
    const data = req.body;
    const result = docIdSchema.safeParse(docId);
    if (!docId || !result.success) {
        throw new CustomError(400, "Invalid document id");
    }

    const doc = await prisma.document.findFirst({
        where: {
            id: docId,
            userId: req.user.id,
            isTrashed: false,
        },
        select: {
            id: true,
            coverImage: true,
        },
    });

    if (!doc) {
        throw new CustomError(404, "Document not found");
    }

    if (data.coverImage !== undefined && doc.coverImage && doc.coverImage !== data.coverImage) {
        await deleteObject(doc.coverImage);
    }

    const updatePayload = {
        ...data,
        ...(data.content !== undefined
            ? { content: encryptDocumentContent(data.content) }
            : {}),
    };

    const updatedDocument = await prisma.document.update({
        where: {
            id: docId,
            userId: req.user.id,
        },
        data: updatePayload,
    });

    await RedisClient.del(`user:doc:${docId}`);
    const decryptedDoc = withDecryptedContent(updatedDocument);

    if (decryptedDoc.coverImage) {
        const url = await generateSignedUrl(decryptedDoc.coverImage);
        res.status(200).json(new ApiResponse(200, "Page updated", { ...decryptedDoc, imageUrl: url }));
        return;
    }

    res.status(200).json(new ApiResponse(200, "Page updated", decryptedDoc));
});

const archiveDocument = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const docId = req.params.id;
    const result = docIdSchema.safeParse(docId);
    if (!docId || !result.success) {
        throw new CustomError(400, "Invalid document id");
    }

    const document = await prisma.document.findFirst({
        where: {
            id: docId,
            userId: req.user.id,
        },
        select: { id: true },
    });

    if (!document) {
        throw new CustomError(404, "Document not found");
    }

    const archiveDocs = applyOperationRecursively("archive");
    await archiveDocs(docId, req.user.id);
    await RedisClient.del(`user:doc:${docId}`);
    await RedisClient.del(`user:docs:${req.user.id}`);
    await RedisClient.del(`docs:trashed:${req.user.id}`);

    res.status(200).json(new ApiResponse(200, "Page archived"));
});

const restoreDocument = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const docId = req.params.id;
    const result = docIdSchema.safeParse(docId);
    if (!docId || !result.success) {
        throw new CustomError(400, "Invalid document id");
    }

    const document = await prisma.document.findFirst({
        where: {
            id: docId,
            userId: req.user.id,
        },
        select: {
            id: true,
            parent: true,
        },
    });

    if (!document) {
        throw new CustomError(404, "Document not found");
    }

    if (document.parent?.isTrashed) {
        throw new CustomError(400, "Cannot restore child while parent is still archived");
    }

    const restoredDocs = applyOperationRecursively("restore");
    await restoredDocs(docId, req.user.id);
    await RedisClient.del(`user:doc:${docId}`);
    await RedisClient.del(`user:docs:${req.user.id}`);
    await RedisClient.del(`docs:trashed:${req.user.id}`);

    res.status(200).json(new ApiResponse(200, "Page restored"));
});

const deleteDocument = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const docId = req.params.id;
    const result = docIdSchema.safeParse(docId);
    if (!docId || !result.success) {
        throw new CustomError(400, "Invalid document id");
    }

    const document = await prisma.document.findUnique({
        where: {
            id: docId,
            userId: req.user.id,
        },
        select: { id: true },
    });

    if (!document) {
        throw new CustomError(404, "Document not found");
    }

    const deleteDocWithChildren = applyOperationRecursively("delete");
    await deleteDocWithChildren(docId, req.user.id);
    await RedisClient.del(`user:doc:${docId}`);
    await RedisClient.del(`user:docs:${req.user.id}`);
    await RedisClient.del(`docs:trashed:${req.user.id}`);

    res.status(200).json(new ApiResponse(200, "Page deleted"));
});

const transferGuestDocument = asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
        throw new CustomError(401, "Unauthorized");
    }

    const { title, content, icon, coverImage } = req.body;
    const newDoc = await prisma.document.create({
        data: {
            title: typeof title === "string" && title.trim() ? title.trim() : "Untitled",
            content: content ? (encryptDocumentContent(content) as object) : undefined,
            icon: typeof icon === "string" ? icon : null,
            coverImage: typeof coverImage === "string" ? coverImage : null,
            userId: req.user.id,
        },
    });

    await RedisClient.del(`user:docs:${req.user.id}`);

    res.status(201).json(
        new ApiResponse(201, "Guest document transferred successfully", withDecryptedContent(newDoc))
    );
});

export {
    getAllDocuments,
    getDocumentById,
    getTrashedDocuments,
    createDocument,
    updateDocument,
    archiveDocument,
    restoreDocument,
    deleteDocument,
    getPublisedDocument,
    transferGuestDocument,
};
