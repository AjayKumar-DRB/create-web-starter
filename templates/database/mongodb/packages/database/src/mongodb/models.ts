import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const UserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['USER', 'ADMIN'], default: 'USER', required: true },
  },
  { timestamps: true }
);

const SessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    csrfToken: { type: String, required: true },
    userAgent: { type: String },
    ipAddress: { type: String },
    expiresAt: { type: Date, required: true, expires: 0 },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const ThemeConfigSchemaMongo = new Schema(
  {
    _id: { type: String, default: 'active' },
    config: { type: Schema.Types.Mixed, required: true },
  },
  { timestamps: true }
);

const NoteSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    content: { type: String, required: true },
    authorId: { type: String, required: true, index: true },
  },
  { timestamps: true }
);

export type MongoUserDoc = InferSchemaType<typeof UserSchema> & { _id: mongoose.Types.ObjectId };
export type MongoSessionDoc = InferSchemaType<typeof SessionSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const UserModel = mongoose.models.User ?? mongoose.model('User', UserSchema);
export const SessionModel = mongoose.models.Session ?? mongoose.model('Session', SessionSchema);
export const ThemeConfigModel =
  mongoose.models.ThemeConfig ?? mongoose.model('ThemeConfig', ThemeConfigSchemaMongo);
export const NoteModel = mongoose.models.Note ?? mongoose.model('Note', NoteSchema);
