import { NextFunction, Request, RequestHandler, Response } from "express";

const asyncHandler = (
    fn: (req: Request, res: Response, next: NextFunction) => unknown
): RequestHandler => {
    return (req: Request, res: Response, next: NextFunction): void => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
};

export { asyncHandler };
