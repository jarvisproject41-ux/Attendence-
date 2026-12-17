export class ValidationError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;
const HTML_TAG_RE = /<\/?[a-zA-Z][^>]*>/g;
const EMAIL_RE = /^[^\s@<>()[\]\\,;:\s@"]+@[^\s@<>()[\]\\,;:\s@"]+\.[^\s@<>()[\]\\,;:\s@"]{2,}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SPREADSHEET_ID_RE = /^[a-zA-Z0-9_-]{5,128}$/;
const SAFE_IMAGE_DATA_URI_RE =
  /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i;

export function sanitizeText(
  value: unknown,
  maxLen = 250,
  options: { stripTags?: boolean; allowEmpty?: boolean } = {}
): string {
  const { stripTags = true, allowEmpty = true } = options;
  if (value === null || value === undefined) {
    if (!allowEmpty) throw new ValidationError('Required text field is missing');
    return '';
  }
  if (typeof value === 'object') {
    throw new ValidationError('Invalid text input format');
  }
  let cleaned = String(value).replace(CONTROL_CHARS_RE, '').trim();
  if (stripTags) {
    cleaned = cleaned.replace(HTML_TAG_RE, '').trim();
  }
  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen).trim();
  }
  if (!allowEmpty && !cleaned) {
    throw new ValidationError('Required text field cannot be empty');
  }
  return cleaned;
}

const MULTILINE_CONTROL_CHARS_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export function sanitizeMultilineText(
  value: unknown,
  maxLen = 1000
): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    throw new ValidationError('Invalid text input format');
  }
  let cleaned = String(value)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(MULTILINE_CONTROL_CHARS_RE, '')
    .replace(HTML_TAG_RE, '');
  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen);
  }
  return cleaned;
}

export function parseRequiredText(
  value: unknown,
  fieldName: string,
  maxLen = 180
): string {
  const cleaned = sanitizeText(value, maxLen, { stripTags: true, allowEmpty: true });
  if (!cleaned) {
    throw new ValidationError(`${fieldName} is required`);
  }
  return cleaned;
}

export function parsePositiveInt(value: unknown, fieldName = 'ID'): number {
  const num = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isInteger(num) || num <= 0 || num > 2147483647) {
    throw new ValidationError(`Invalid ${fieldName}`);
  }
  return num;
}

export function parseOptionalPositiveInt(
  value: unknown,
  fieldName = 'ID'
): number | null {
  if (value === undefined || value === null || value === '') return null;
  return parsePositiveInt(value, fieldName);
}

export function parseBoundedInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  fieldName = 'value'
): number {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new ValidationError(`${fieldName} must be an integer between ${min} and ${max}`);
  }
  return num;
}

export function parseEmail(value: unknown, required = true): string {
  const cleaned = sanitizeText(value, 254, { stripTags: true, allowEmpty: true }).toLowerCase();
  if (!cleaned) {
    if (required) throw new ValidationError('Valid email address is required');
    return '';
  }
  if (!EMAIL_RE.test(cleaned)) {
    throw new ValidationError('Invalid email address format');
  }
  return cleaned;
}

export function parseIsoDate(value: unknown, fallback?: string): string {
  const raw = value === undefined || value === null || value === ''
    ? fallback || ''
    : sanitizeText(value, 10, { stripTags: true, allowEmpty: true });
  if (!raw || !ISO_DATE_RE.test(raw)) {
    throw new ValidationError('Invalid date format (expected YYYY-MM-DD)');
  }
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    throw new ValidationError('Invalid calendar date');
  }
  return raw;
}

export function parseTimeHHMM(value: unknown, fieldName = 'Time'): string {
  const raw = sanitizeText(value, 5, { stripTags: true, allowEmpty: true });
  if (!TIME_HHMM_RE.test(raw)) {
    throw new ValidationError(`${fieldName} must be in HH:MM 24-hour format`);
  }
  return raw;
}

export function parseEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldName = 'value'
): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    throw new ValidationError(`Invalid ${fieldName}`);
  }
  return value as T;
}

export function validatePasswordStrength(password: unknown, fieldName = 'Password'): string {
  if (typeof password !== 'string') {
    throw new ValidationError(`${fieldName} must be a string`);
  }
  if (password.includes('\x00')) {
    throw new ValidationError(`${fieldName} contains invalid characters`);
  }
  if (password.length < 6) {
    throw new ValidationError(`${fieldName} must be at least 6 characters`);
  }
  if (password.length > 128) {
    throw new ValidationError(`${fieldName} must not exceed 128 characters`);
  }
  if (!password.trim()) {
    throw new ValidationError(`${fieldName} cannot be whitespace only`);
  }
  return password;
}

export function validateImageDataUri(
  value: unknown,
  maxBytes = 5 * 1024 * 1024
): { mimeType: string; dataUri: string } {
  if (typeof value !== 'string') {
    throw new ValidationError('Valid image data URI is required');
  }
  const trimmed = value.trim();
  const match = SAFE_IMAGE_DATA_URI_RE.exec(trimmed);
  if (!match) {
    throw new ValidationError(
      'Unsupported image format. Only JPEG, PNG, and WEBP base64 images are permitted.'
    );
  }
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const base64Body = match[2];
  const estimatedBytes = Math.floor((base64Body.length * 3) / 4);
  if (estimatedBytes < 32 || estimatedBytes > maxBytes) {
    throw new ValidationError(
      `Image payload must be between 32 bytes and ${Math.round(maxBytes / (1024 * 1024))}MB`
    );
  }
  return { mimeType, dataUri: trimmed };
}

export function validateSpreadsheetId(value: unknown): string {
  const raw = sanitizeText(value, 128, { stripTags: true, allowEmpty: true });
  if (!SPREADSHEET_ID_RE.test(raw)) {
    throw new ValidationError('Invalid Google Spreadsheet ID');
  }
  return raw;
}

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const REQUEST_KEY_RE = /^[a-zA-Z0-9_-]{8,128}$/;

export function parseHexColor(
  value: unknown,
  fieldName = 'Color',
  fallback?: string
): string {
  if ((value === undefined || value === null || value === '') && fallback) {
    return fallback.toUpperCase();
  }
  const raw = sanitizeText(value, 7, { stripTags: true, allowEmpty: true }).toUpperCase();
  if (!HEX_COLOR_RE.test(raw)) {
    throw new ValidationError(`${fieldName} must be a valid 6-digit hex color (e.g. #5B8DEF)`);
  }
  return raw;
}

export function parseOptionalRequestKey(
  value: unknown,
  fieldName = 'Request key'
): string | null {
  if (value === undefined || value === null || value === '') return null;
  const raw = sanitizeText(value, 128, { stripTags: true, allowEmpty: true });
  if (!REQUEST_KEY_RE.test(raw)) {
    throw new ValidationError(`Invalid ${fieldName}`);
  }
  return raw;
}

