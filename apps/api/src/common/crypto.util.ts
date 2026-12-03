import crypto from 'node:crypto';

const DEV_STAFF_JWT = 'gastro_qr_dev_jwt_secret_key_change_in_prod_32';
const DEV_GUEST_JWT = 'gastro_qr_dev_guest_secret_key_change_in_prod';
const DEV_RECEIPT_SECRET = 'gastro_qr_dev_receipt_secret_change_in_prod';
const DEV_ENCRYPTION_SECRET = 'gastro_qr_dev_aes_master_key_change_in_prod';

const INSECURE_PLACEHOLDERS = new Set([
  DEV_STAFF_JWT,
  DEV_GUEST_JWT,
  DEV_RECEIPT_SECRET,
  DEV_ENCRYPTION_SECRET,
  'cambia_este_secreto_jwt_en_produccion_min_32_caracteres',
  'cambia_este_secreto_guest_en_produccion_min_32_chars',
]);

export function assertProductionSecrets(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const jwt = process.env.JWT_SECRET?.trim() || '';
  const guest = process.env.GUEST_SESSION_SECRET?.trim() || '';
  if (jwt.length < 32 || INSECURE_PLACEHOLDERS.has(jwt)) {
    throw new Error('JWT_SECRET inválido o ausente en NODE_ENV=production (mínimo 32 caracteres).');
  }
  if (guest.length < 32 || INSECURE_PLACEHOLDERS.has(guest)) {
    throw new Error(
      'GUEST_SESSION_SECRET inválido o ausente en NODE_ENV=production (mínimo 32 caracteres).',
    );
  }
}

export function getStaffJwtSecret(): string {
  assertProductionSecrets();
  return process.env.JWT_SECRET?.trim() || DEV_STAFF_JWT;
}

export function getGuestJwtSecret(): string {
  assertProductionSecrets();
  return process.env.GUEST_SESSION_SECRET?.trim() || DEV_GUEST_JWT;
}

export function getReceiptJwtSecret(): string {
  const explicit = process.env.RECEIPT_SECRET?.trim();
  if (explicit) return explicit;
  return `${getGuestJwtSecret()}:receipt`;
}

function deriveAesKey(): Buffer {
  const raw =
    process.env.WOMPI_ENCRYPTION_KEY?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    DEV_ENCRYPTION_SECRET;
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

const ENC_PREFIX = 'enc:v1:';

/**
 * Cifra secretos sensibles (llaves Wompi) con AES-256-GCM para almacenarlos en BD.
 */
export function encryptSecret(plainText: string | null | undefined): string | null {
  const trimmed = plainText?.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith(ENC_PREFIX)) return trimmed;

  const key = deriveAesKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Descifra secretos almacenados con encryptSecret; soporta texto plano heredado.
 */
export function decryptSecret(stored: string | null | undefined): string {
  const val = stored?.trim() || '';
  if (!val) return '';
  if (!val.startsWith(ENC_PREFIX)) return val;

  const payload = val.slice(ENC_PREFIX.length);
  const parts = payload.split(':');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const encrypted = Buffer.from(parts[2], 'base64');
    const key = deriveAesKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

/**
 * Genera un PIN numérico aleatorio de 4 dígitos usando CSPRNG.
 */
export function generateFourDigitPin(): string {
  return String(crypto.randomInt(1000, 10000));
}

export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  const configured = (process.env.FRONTEND_ORIGIN || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (configured.includes(origin)) return true;

  if (process.env.NODE_ENV !== 'production') {
    if (
      /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+)(:\d+)?$/i.test(
        origin,
      )
    ) {
      return true;
    }
    if (/^https:\/\/[a-z0-9-]+\.([a-z0-9-]+\.)?devtunnels\.ms$/i.test(origin)) {
      return true;
    }
  }
  return configured.length === 0 && process.env.NODE_ENV !== 'production';
}

export function resolveWompiCredentials(restaurant?: {
  wompiEnv?: string | null;
  wompiPublicKey?: string | null;
  wompiPrivateKey?: string | null;
  wompiIntegritySecret?: string | null;
  wompiEventsSecret?: string | null;
} | null) {
  const rawPub = restaurant?.wompiPublicKey?.trim() || process.env.WOMPI_PUBLIC_KEY || '';
  const rawPrv = decryptSecret(restaurant?.wompiPrivateKey) || process.env.WOMPI_PRIVATE_KEY || '';
  const rawInt =
    decryptSecret(restaurant?.wompiIntegritySecret) || process.env.WOMPI_INTEGRITY_SECRET || '';
  const rawEvt =
    decryptSecret(restaurant?.wompiEventsSecret) || process.env.WOMPI_EVENTS_SECRET || '';

  const envFromDbOrProcess = restaurant?.wompiPublicKey?.trim()
    ? restaurant.wompiEnv
    : process.env.WOMPI_ENV || 'sandbox';

  const env: 'sandbox' | 'production' =
    rawPub.startsWith('pub_prod_') || envFromDbOrProcess === 'production'
      ? 'production'
      : 'sandbox';

  const publicKey = rawPub || 'pub_test_sandbox_demo';
  const integritySecret = rawInt || 'test_integrity_sandbox_secret';
  const eventsSecret = rawEvt || 'test_events_hmac_secret';

  const isRealConfigured =
    Boolean(rawPub) &&
    rawPub !== 'pub_test_sandbox_demo' &&
    Boolean(rawInt) &&
    rawInt !== 'test_integrity_sandbox_secret';

  const apiBaseUrl =
    env === 'production' ? 'https://production.wompi.co/v1' : 'https://sandbox.wompi.co/v1';

  return {
    env,
    publicKey,
    privateKey: rawPrv,
    integritySecret,
    eventsSecret,
    isRealConfigured,
    apiBaseUrl,
  };
}
