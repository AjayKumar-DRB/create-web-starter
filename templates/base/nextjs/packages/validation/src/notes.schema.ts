import { z } from 'zod';

export const CreateNoteSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required').max(120),
    content: z.string().trim().min(1, 'Content is required').max(2000),
  })
  .strict();

export type CreateNoteInput = z.infer<typeof CreateNoteSchema>;

export interface NoteDto {
  id: string;
  title: string;
  content: string;
  authorId: string;
  createdAt: string;
}
