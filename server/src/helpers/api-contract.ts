import { NextFunction, Request, Response } from "express";

class ApiResponse<T = null> {
    statusCode: number;
    message: string;
    data: T | null;
    success: boolean;

    constructor(statusCode: number, message: string, data: T | null = null) {
        this.statusCode = statusCode;
        this.message = message;
        this.data = data;
        this.success = statusCode >= 200 && statusCode < 300;
    }
}

class CustomError extends Error {
    statusCode: number;
    success: boolean;

    constructor(statusCode: number, message: string) {
        super(message);
        this.statusCode = statusCode;
        this.success = false;
        this.name = "CustomError";
        Error.captureStackTrace(this, this.constructor);
    }
}

interface HttpError extends Error {
    statusCode?: number;
    status?: number;
}

const errorHandler = (err: HttpError, req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
        next(err);
        return;
    }

    const statusCode = err.statusCode || err.status || 500;
    const message = err.message || "Internal server error";

    if (statusCode >= 500) {
        console.error(`[${req.method} ${req.originalUrl}]`, err);
    }

    res.status(statusCode).json({
        success: false,
        message,
    });
};

export { ApiResponse, CustomError, errorHandler };
