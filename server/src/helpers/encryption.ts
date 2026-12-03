import crypto from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 12;

interface EncryptedPayload {
  __encrypted: true;
  v: number;
  iv: string;
  tag: string;
  data: string;
}

const getEncryptionKey = (): Buffer => {
  const secret =
    process.env.DOCUMENT_ENCRYPTION_KEY as string
  return crypto.createHash("sha256").update(secret).digest();
};

export const isEncryptedPayload = (value: unknown): value is EncryptedPayload => {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.__encrypted === true &&
    typeof obj.iv === "string" &&
    typeof obj.tag === "string" &&
    typeof obj.data === "string"
  );
};

export const encryptDocumentContent = (content: unknown): unknown => {
  if (content === null || content === undefined) {
    return content;
  }
  if (isEncryptedPayload(content)) {
    return content;
  }

  const key = getEncryptionKey();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const plaintext = JSON.stringify(content);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  const payload: EncryptedPayload = {
    __encrypted: true,
    v: 1,
    iv: iv.toString("base64"),
    tag: authTag.toString("base64"),
    data: encrypted.toString("base64"),
  };

  return payload;
};

export const decryptDocumentContent = (content: unknown): unknown => {
  if (!isEncryptedPayload(content)) {
    return content;
  }

  try {
    const key = getEncryptionKey();
    const iv = Buffer.from(content.iv, "base64");
    const authTag = Buffer.from(content.tag, "base64");
    const encryptedData = Buffer.from(content.data, "base64");

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([
      decipher.update(encryptedData),
      decipher.final(),
    ]).toString("utf8");

    return JSON.parse(decrypted);
  } catch (error) {
    console.error("Failed to decrypt document content:", error);
    return null;
  }
};

