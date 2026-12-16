const format = 'omc-suzune-encrypted';
const version = 1;
const iterations = 600_000;
const kdf = 'PBKDF2-SHA256';
const cipher = 'AES-256-GCM';
const encoder = new TextEncoder();
const additionalData = encoder.encode(`${format}:${version}`);

export const cryptoAvailable = Boolean(globalThis.crypto?.subtle);
export const cryptoHint = '密码备份需要浏览器支持 Web Crypto，请使用 HTTPS 或 localhost 打开铃音。';

function encode(bytes: Uint8Array) {
  let binary = '';
  for (let pos = 0; pos < bytes.length; pos += 8192) {
    binary += String.fromCharCode(...bytes.subarray(pos, pos + 8192));
  }
  return btoa(binary);
}

function decode(value: unknown) {
  if (typeof value !== 'string') throw new Error();
  return Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
}

async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function encryptBackup(data: unknown, password: string) {
  if (!cryptoAvailable) throw new Error(cryptoHint);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await derive(password, salt);
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, encoder.encode(JSON.stringify(data)));
  return { format, version, kdf, iterations, cipher, salt: encode(salt), iv: encode(iv), ciphertext: encode(new Uint8Array(bytes)) };
}

export function isEncryptedBackup(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && ('ciphertext' in value || ('format' in value && value.format === format));
}

export async function decryptBackup(file: Record<string, unknown>, password: string): Promise<unknown> {
  if (!cryptoAvailable) throw new Error(cryptoHint);
  // Only accept this version's fixed parameters. An imported file cannot set
  // the cost of key derivation or select a weaker algorithm.
  if (file.format !== format || file.version !== version || file.kdf !== kdf || file.iterations !== iterations || file.cipher !== cipher) {
    throw new Error('加密备份格式或版本不受支持');
  }
  try {
    const salt = decode(file.salt);
    const iv = decode(file.iv);
    const ciphertext = decode(file.ciphertext);
    if (salt.length !== 16 || iv.length !== 12 || ciphertext.length <= 16) throw new Error();
    const key = await derive(password, salt);
    const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, ciphertext);
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error('备份密码错误或文件已损坏，未导入账号');
  }
}
