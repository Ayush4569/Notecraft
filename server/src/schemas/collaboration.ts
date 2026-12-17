import { z } from "zod"

const createCollaborationSchema = z.object({
    documentId: z.string().min(1, "Document ID is required"),

    collaborators: z.array(
        z.object({
            email: z.string().trim().email({ message: "Enter a valid email" }),
            permission: z.enum(["EDITOR", "READER"], {
                message: "Invalid permission"
            })
        })
    )
    .min(1, "Enter at least 1 collaborator")
    .refine(
        (collaborators) => 
            new Set(collaborators.map(c => c.email.toLowerCase())).size == collaborators.length,
            { message: "Duplicate email addresses are not allowed" }
        )
})

export type CreateCollaborationInput = z.infer<typeof createCollaborationSchema>;

export {
    createCollaborationSchema
}