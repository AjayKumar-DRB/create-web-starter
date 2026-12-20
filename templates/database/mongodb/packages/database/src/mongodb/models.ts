import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const UserSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: {{#if PRIMARY_MONGODB_WITH_OAUTH}}{ type: String, required: false, default: null }{{else}}{ type: String, required: true }{{/if}},
    role: { type: String, enum: ['USER', 'ADMIN'], default: 'USER', required: true },{{#if PRIMARY_MONGODB_WITH_OAUTH}}
    pendingOAuth: {
      type: new Schema(
        {
          provider: { type: String, enum: ['google', 'github'], required: true },
          providerAccountId: { type: String, required: true },
          email: { type: String, required: true, lowercase: true, trim: true },
          claimToken: { type: String, default: null },
          claimExpiresAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: undefined,
    },{{/if}}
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
);{{#if PRIMARY_MONGODB_WITH_OAUTH}}

const OAuthAccountSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    provider: { type: String, enum: ['google', 'github'], required: true },
    providerAccountId: { type: String, required: true },
    email: { type: String, required: true, lowercase: true, trim: true },
  },
  { timestamps: true }
);

OAuthAccountSchema.index({ provider: 1, providerAccountId: 1 }, { unique: true });
OAuthAccountSchema.index({ userId: 1, provider: 1 }, { unique: true });

const OAuthStateSchema = new Schema(
  {
    stateHash: { type: String, required: true, unique: true },
    txTokenHash: { type: String, required: true },
    provider: { type: String, enum: ['google', 'github'], required: true },
    sealedCodeVerifier: { type: String, required: true },
    nonceHash: { type: String, default: null },
    mode: { type: String, enum: ['login', 'link'], required: true },
    linkingUserId: { type: String, default: null },
    returnTo: { type: String, required: true },
    // Background cleanup only; security always checks `expiresAt > now` atomically.
    expiresAt: { type: Date, required: true, expires: 0 },
  },
  { timestamps: true }
);{{/if}}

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
export const SessionModel = mongoose.models.Session ?? mongoose.model('Session', SessionSchema);{{#if PRIMARY_MONGODB_WITH_OAUTH}}
export const OAuthAccountModel =
  mongoose.models.OAuthAccount ?? mongoose.model('OAuthAccount', OAuthAccountSchema);
export const OAuthStateModel =
  mongoose.models.OAuthState ?? mongoose.model('OAuthState', OAuthStateSchema);{{/if}}
export const ThemeConfigModel =
  mongoose.models.ThemeConfig ?? mongoose.model('ThemeConfig', ThemeConfigSchemaMongo);
export const NoteModel = mongoose.models.Note ?? mongoose.model('Note', NoteSchema);
