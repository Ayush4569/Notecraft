import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { validate } from "../middlewares/zod.middleware";
import { createCollaborationSchema } from "../schemas/collaboration";
import { createCollaboration } from "../controllers/collaboration.controller";

const router: Router = Router()

router.post("/", authMiddleware, validate(createCollaborationSchema), createCollaboration)

export default router