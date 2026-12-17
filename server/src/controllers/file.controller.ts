import { Request, Response } from "express";
import { generateSignedUrl, deleteObject } from "../helpers/uploadthing.service";
import { asyncHandler } from "../helpers/asyncHandler";
import { ApiResponse, CustomError } from "../helpers/api-contract";

const getFile = asyncHandler(async (req: Request, res: Response) => {
    const fileKey = req.query.key;
    const key = fileKey ? decodeURIComponent(fileKey as string) : "";

    if (!key) {
        throw new CustomError(400, "Invalid key");
    }

    const signedUrl: string | null = await generateSignedUrl(key, 60);
    if (!signedUrl) {
        throw new CustomError(500, "Failed to render file");
    }

    res.redirect(302, signedUrl);
});

const deleteFile = asyncHandler(async (req: Request, res: Response) => {
    const url = req.query.url as string;
    let key: string = url;

    if (url && (url.includes("?key=") || url.includes("&key="))) {
        try {
            const parsedUrl = new URL(url);
            const parsedKey = parsedUrl.searchParams.get("key");
            if (parsedKey) {
                key = parsedKey;
            }
        } catch {
            const parts = url.split("key=");
            if (parts.length > 1) {
                key = parts[1].split("&")[0];
            }
        }
    }

    const isDeleted = await deleteObject(key);
    if (!isDeleted) {
        throw new CustomError(500, "Failed to delete");
    }

    res.status(200).json(new ApiResponse(200, "File deleted"));
});

export { getFile, deleteFile };
