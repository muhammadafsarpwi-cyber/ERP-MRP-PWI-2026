import * as crypto from 'crypto';

let hasWarnedMissingSecret = false;

const deriveKey = (secret: string): Buffer => crypto.createHash('sha256').update(secret).digest();

/**
 * Current encryption key: AI_ENCRYPTION_SECRET (dedicated, recommended).
 * Falls back to JWT_SECRET with a warning so existing deployments keep
 * working. There is NO hard-coded fallback: with neither set, encryption fails.
 */
function getEncryptionKey(): Buffer {
  const dedicated = process.env.AI_ENCRYPTION_SECRET;
  if (dedicated) return deriveKey(dedicated);
  if (!hasWarnedMissingSecret) {
    console.warn(
      '[SECURITY WARNING] AI_ENCRYPTION_SECRET is not defined in .env. Falling back to key derived from JWT_SECRET. For production security, define a dedicated 32+ character AI_ENCRYPTION_SECRET.',
    );
    hasWarnedMissingSecret = true;
  }
  if (process.env.JWT_SECRET) return deriveKey(process.env.JWT_SECRET);
  throw new Error('No encryption secret configured: set AI_ENCRYPTION_SECRET in backend/.env.');
}

/**
 * Keys tried when decrypting: the current key first, then the legacy
 * JWT_SECRET-derived key, so values saved before AI_ENCRYPTION_SECRET was
 * introduced still decrypt. Re-saving a value re-encrypts it with the current key.
 */
function getDecryptionKeys(): Buffer[] {
  const keys: Buffer[] = [];
  try {
    keys.push(getEncryptionKey());
  } catch {
    /* no current key */
  }
  if (process.env.AI_ENCRYPTION_SECRET && process.env.JWT_SECRET) {
    keys.push(deriveKey(process.env.JWT_SECRET));
  }
  return keys;
}

/**
 * Encrypt sensitive plain text (e.g., API keys) using AES-256-GCM.
 * Output format: iv_hex:auth_tag_hex:cipher_text_hex
 */
export function encryptSecret(plainText: string): string {
  if (!plainText) return '';
  const iv = crypto.randomBytes(12);
  const key = getEncryptionKey();
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  let encrypted = cipher.update(plainText, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
}

/**
 * Decrypt cipher text produced by `encryptSecret`.
 */
export function decryptSecret(cipherText: string): string {
  if (!cipherText) return '';
  // If text is not encrypted in the iv:tag:payload format, return empty or safe fallback
  const parts = cipherText.split(':');
  if (parts.length !== 3) {
    return '';
  }
  const [ivHex, tagHex, encryptedHex] = parts;
  let lastError: Error | null = null;
  for (const key of getDecryptionKeys()) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
      let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    } catch (err) {
      lastError = err as Error;
    }
  }
  console.error('[CryptoUtil] Failed to decrypt secret:', lastError?.message ?? 'no decryption key configured');
  return '';
}

/**
 * Mask an API key for safe UI display (e.g., "AIzaSy...9xQ2").
 */
export function maskApiKey(apiKey: string): string {
  if (!apiKey) return '';
  const trimmed = apiKey.trim();
  if (trimmed.length <= 8) {
    return '••••••••';
  }
  const prefix = trimmed.slice(0, 6);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••••••${suffix}`;
}

