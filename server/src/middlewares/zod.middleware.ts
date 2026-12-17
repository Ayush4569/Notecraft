
import { ZodType } from "zod";
import { Response, Request, NextFunction } from "express";

export const validate = (schema: ZodType) => {
    return (req: Request, res: Response, next: NextFunction) => {
        const result = schema.safeParse(req.body ?? {})

        if (!result.success) {
            res.status(400).json({
                success: false,
                message: result.error.issues[0]?.message || "Invalid request data"
            });
            return ;
        }
        req.body = result.data
        next()
    }
}

