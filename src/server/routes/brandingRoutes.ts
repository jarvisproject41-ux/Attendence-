import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { eq } from 'drizzle-orm';
import { db, getSqliteClient } from '../../db/index.ts';
import { brandingSettings, organizations } from '../../db/schema.ts';
import { type AuthRequest, requireAuth, requireRole } from '../auth.ts';
import { logActivity } from '../helpers.ts';
import { sensitiveMutationLimiter } from '../security/rateLimiter.ts';
import { recordSecurityEvent } from '../security/securityEvents.ts';
import {
  parseHexColor,
  parseRequiredText,
  sanitizeText,
  validateImageDataUri,
  ValidationError,
} from '../security/validation.ts';
import { parseImageDataUri } from '../firebase/storageRest.ts';

const router = Router();

export const DEFAULT_WEBSITE_NAME = 'Institute Portal';
export const DEFAULT_INSTITUTE_NAME = 'Institute Portal';
export const DEFAULT_SHORT_NAME = 'Portal';
export const DEFAULT_TAB_TITLE = 'Institute Portal';
export const DEFAULT_PRIMARY_COLOR = '#5B8DEF';
export const DEFAULT_SECONDARY_COLOR = '#55BFA5';

const MAX_LOGO_BYTES = 300 * 1024; // 300 KB (<= ~400 KB base64 for reliable cloud sync)
const MAX_FAVICON_BYTES = 64 * 1024; // 64 KB (<= ~86 KB base64 for reliable cloud sync)
const SAFE_BRANDING_FILE_RE = /^org_\d+_(logo|favicon)_[a-f0-9]{16,32}\.(png|jpg|webp)$/;
const BRANDING_DIR = path.resolve(process.cwd(), 'data', 'branding');

export interface PublicBrandingPayload {
  websiteName: string;
  instituteName: string;
  shortName: string;
  browserTabTitle: string;
  logoUrl: string;
  faviconUrl: string;
  hasLogo: boolean;
  hasFavicon: boolean;
  primaryColor: string;
  secondaryColor: string;
  updatedAt: string | null;
}

interface RawBrandingRow {
  id: number;
  organization_id: number;
  website_name: string;
  institute_name: string;
  short_name: string;
  browser_tab_title: string;
  logo_data: string;
  logo_mime_type: string;
  logo_storage_path: string;
  logo_local_file: string;
  favicon_data: string;
  favicon_mime_type: string;
  favicon_storage_path: string;
  favicon_local_file: string;
  primary_color: string;
  secondary_color: string;
  updated_at: number | null;
}

function neutralizeLegacyName(raw: unknown, fallback: string): string {
  const cleaned = typeof raw === 'string' ? raw.trim() : '';
  if (!cleaned || /datapilot/i.test(cleaned)) {
    return fallback;
  }
  return cleaned;
}

function hasValidMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function extensionForSafeMime(mimeType: string): 'png' | 'jpg' | 'webp' {
  if (mimeType === 'image/png') return 'png';
  if (mimeType === 'image/webp') return 'webp';
  return 'jpg';
}

function mimeForExtension(ext: string): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return null;
}

function resolveSafeBrandingFile(fileName: string): string | null {
  if (!fileName || path.basename(fileName) !== fileName) return null;
  if (!SAFE_BRANDING_FILE_RE.test(fileName)) return null;
  const resolved = path.resolve(BRANDING_DIR, fileName);
  if (!resolved.startsWith(BRANDING_DIR + path.sep)) return null;
  return resolved;
}

function removeSafeBrandingFile(fileName: string): void {
  const resolved = resolveSafeBrandingFile(fileName);
  if (!resolved) return;
  try {
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
    }
  } catch (err) {
    console.warn('Unable to remove superseded branding file:', err);
  }
}

function writeSafeBrandingFile(
  orgId: number,
  kind: 'logo' | 'favicon',
  buffer: Buffer,
  mimeType: string
): string {
  fs.mkdirSync(BRANDING_DIR, { recursive: true });
  const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 20);
  const ext = extensionForSafeMime(mimeType);
  const fileName = `org_${orgId}_${kind}_${hash}.${ext}`;
  const resolved = resolveSafeBrandingFile(fileName);
  if (!resolved) {
    throw new ValidationError('Invalid branding asset destination');
  }
  fs.writeFileSync(resolved, buffer, { mode: 0o600 });
  return fileName;
}

function formatPublicBranding(
  row: RawBrandingRow | null,
  orgName?: string | null
): PublicBrandingPayload {
  const safeOrgName = neutralizeLegacyName(orgName, DEFAULT_INSTITUTE_NAME);
  if (!row) {
    return {
      websiteName: DEFAULT_WEBSITE_NAME,
      instituteName: safeOrgName,
      shortName: DEFAULT_SHORT_NAME,
      browserTabTitle: DEFAULT_TAB_TITLE,
      logoUrl: '',
      faviconUrl: '',
      hasLogo: false,
      hasFavicon: false,
      primaryColor: DEFAULT_PRIMARY_COLOR,
      secondaryColor: DEFAULT_SECONDARY_COLOR,
      updatedAt: null,
    };
  }

  const version = row.updated_at ? String(row.updated_at) : String(row.id);
  const logoTag = row.logo_data
    ? crypto.createHash('sha1').update(row.logo_data).digest('hex').slice(0, 10)
    : row.logo_local_file
      ? row.logo_local_file.replace(/[^a-zA-Z0-9]/g, '').slice(-10)
      : version;
  const favTag = row.favicon_data
    ? crypto.createHash('sha1').update(row.favicon_data).digest('hex').slice(0, 10)
    : row.favicon_local_file
      ? row.favicon_local_file.replace(/[^a-zA-Z0-9]/g, '').slice(-10)
      : version;

  const hasLogo = Boolean(
    (row.logo_data && row.logo_data.length > 0) ||
      (row.logo_local_file && resolveSafeBrandingFile(row.logo_local_file))
  );
  const hasFavicon = Boolean(
    (row.favicon_data && row.favicon_data.length > 0) ||
      (row.favicon_local_file && resolveSafeBrandingFile(row.favicon_local_file))
  );
  const websiteName = sanitizeText(row.website_name, 100) || DEFAULT_WEBSITE_NAME;
  const instituteName = sanitizeText(row.institute_name, 140) || safeOrgName;
  const shortName = sanitizeText(row.short_name, 30) || DEFAULT_SHORT_NAME;
  const browserTabTitle = sanitizeText(row.browser_tab_title, 120) || websiteName;

  const primaryColor = /^#[0-9A-Fa-f]{6}$/.test(row.primary_color || '')
    ? row.primary_color.toUpperCase()
    : DEFAULT_PRIMARY_COLOR;
  const secondaryColor = /^#[0-9A-Fa-f]{6}$/.test(row.secondary_color || '')
    ? row.secondary_color.toUpperCase()
    : DEFAULT_SECONDARY_COLOR;

  return {
    websiteName,
    instituteName,
    shortName,
    browserTabTitle,
    logoUrl: hasLogo ? `/api/branding/asset/logo?v=${encodeURIComponent(`${version}_${logoTag}`)}` : '',
    faviconUrl: hasFavicon ? `/api/branding/asset/favicon?v=${encodeURIComponent(`${version}_${favTag}`)}` : '',
    hasLogo,
    hasFavicon,
    primaryColor,
    secondaryColor,
    updatedAt: row.updated_at ? new Date(row.updated_at * 1000).toISOString() : null,
  };
}

export function getPublicBrandingSync(organizationId?: number): PublicBrandingPayload {
  try {
    const sqlite = getSqliteClient();
    const orgRow = organizationId
      ? (sqlite
          .prepare('SELECT id, name FROM organizations WHERE id = ? LIMIT 1')
          .get(organizationId) as { id: number; name: string } | undefined)
      : (sqlite
          .prepare('SELECT id, name FROM organizations ORDER BY id ASC LIMIT 1')
          .get() as { id: number; name: string } | undefined);

    if (!orgRow) {
      return formatPublicBranding(null, null);
    }

    const row = sqlite
      .prepare('SELECT * FROM branding_settings WHERE organization_id = ? LIMIT 1')
      .get(orgRow.id) as RawBrandingRow | undefined;

    return formatPublicBranding(row ?? null, orgRow.name);
  } catch (err) {
    console.warn('Branding lookup fallback:', err);
    return formatPublicBranding(null, null);
  }
}

function validateAndParseBrandingAsset(
  rawDataUri: unknown,
  kind: 'logo' | 'favicon'
): { dataUri: string; mimeType: string; buffer: Buffer } {
  const maxBytes = kind === 'logo' ? MAX_LOGO_BYTES : MAX_FAVICON_BYTES;
  const validated = validateImageDataUri(rawDataUri, maxBytes);
  const parsed = parseImageDataUri(validated.dataUri, { allowSvg: false });
  if (!parsed) {
    throw new ValidationError(
      `Invalid ${kind} image. Only PNG, JPEG, and WEBP images are allowed.`
    );
  }
  if (!hasValidMagicBytes(parsed.buffer, validated.mimeType)) {
    throw new ValidationError(
      `${kind === 'logo' ? 'Logo' : 'Favicon'} file content does not match its image format.`
    );
  }
  return {
    dataUri: validated.dataUri,
    mimeType: validated.mimeType,
    buffer: parsed.buffer,
  };
}

// Public read-only endpoint so login screen and browser tab reflect branding before authentication.
// Never exposes admin IDs, internal paths, or raw blobs.
router.get('/', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const branding = getPublicBrandingSync();
  return res.json({ branding });
});

// Public asset endpoint serving validated PNG/JPEG/WEBP logo or favicon bytes with nosniff.
router.get('/asset/:kind', (req, res) => {
  const kind = req.params.kind;
  if (kind !== 'logo' && kind !== 'favicon') {
    return res.status(404).json({ error: 'Branding asset not found' });
  }

  try {
    const sqlite = getSqliteClient();
    const orgRow = sqlite
      .prepare('SELECT id FROM organizations ORDER BY id ASC LIMIT 1')
      .get() as { id: number } | undefined;
    if (!orgRow) {
      return res.status(404).json({ error: 'Branding asset not found' });
    }

    const row = sqlite
      .prepare('SELECT * FROM branding_settings WHERE organization_id = ? LIMIT 1')
      .get(orgRow.id) as RawBrandingRow | undefined;
    if (!row) {
      return res.status(404).json({ error: 'Branding asset not found' });
    }

    const dataUri = kind === 'logo' ? row.logo_data : row.favicon_data;
    const localFile = kind === 'logo' ? row.logo_local_file : row.favicon_local_file;

    let buffer: Buffer | null = null;
    let mimeType: string | null = null;

    if (dataUri) {
      const parsed = parseImageDataUri(dataUri, { allowSvg: false });
      if (parsed && hasValidMagicBytes(parsed.buffer, parsed.mimeType)) {
        buffer = parsed.buffer;
        mimeType = parsed.mimeType;
      }
    }

    if (!buffer && localFile) {
      const resolved = resolveSafeBrandingFile(localFile);
      if (resolved && fs.existsSync(resolved)) {
        const ext = path.extname(resolved).replace('.', '').toLowerCase();
        const inferredMime = mimeForExtension(ext);
        if (inferredMime) {
          const diskBytes = fs.readFileSync(resolved);
          if (hasValidMagicBytes(diskBytes, inferredMime)) {
            buffer = diskBytes;
            mimeType = inferredMime;
          }
        }
      }
    }

    if (!buffer || !mimeType) {
      return res.status(404).json({ error: 'Branding asset not found' });
    }

    const ext = extensionForSafeMime(mimeType);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Disposition', `inline; filename="${kind}.${ext}"`);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.status(200).send(buffer);
  } catch (err) {
    console.error('Serve branding asset error:', err);
    return res.status(500).json({ error: 'Failed to load branding asset' });
  }
});

// Admin-only update for all 8 website branding fields.
router.put(
  '/',
  requireAuth,
  requireRole('admin'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const user = req.authUser!;
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
        string,
        unknown
      >;

      const websiteName = parseRequiredText(body.websiteName, 'Website name', 100);
      const instituteName = parseRequiredText(body.instituteName, 'Institute name', 140);
      const shortName =
        sanitizeText(body.shortName, 30, { stripTags: true, allowEmpty: true }) ||
        websiteName.slice(0, 16) ||
        DEFAULT_SHORT_NAME;
      const browserTabTitle =
        sanitizeText(body.browserTabTitle, 120, { stripTags: true, allowEmpty: true }) ||
        websiteName;
      const primaryColor = parseHexColor(
        body.primaryColor,
        'Primary theme color',
        DEFAULT_PRIMARY_COLOR
      );
      const secondaryColor = parseHexColor(
        body.secondaryColor,
        'Secondary theme color',
        DEFAULT_SECONDARY_COLOR
      );

      const removeLogo = body.removeLogo === true;
      const removeFavicon = body.removeFavicon === true;

      let parsedLogo: { dataUri: string; mimeType: string; buffer: Buffer } | null = null;
      if (typeof body.logoData === 'string' && body.logoData.trim() !== '') {
        parsedLogo = validateAndParseBrandingAsset(body.logoData, 'logo');
      }

      let parsedFavicon: { dataUri: string; mimeType: string; buffer: Buffer } | null = null;
      if (typeof body.faviconData === 'string' && body.faviconData.trim() !== '') {
        parsedFavicon = validateAndParseBrandingAsset(body.faviconData, 'favicon');
      }

      const [existing] = await db
        .select()
        .from(brandingSettings)
        .where(eq(brandingSettings.organizationId, user.organizationId))
        .limit(1);

      let nextLogoData = existing?.logoData || '';
      let nextLogoMime = existing?.logoMimeType || '';
      let nextLogoLocalFile = existing?.logoLocalFile || '';
      let nextLogoStoragePath = existing?.logoStoragePath || '';
      let oldLogoFileToRemove = '';

      if (removeLogo) {
        oldLogoFileToRemove = nextLogoLocalFile;
        nextLogoData = '';
        nextLogoMime = '';
        nextLogoLocalFile = '';
        nextLogoStoragePath = '';
      } else if (parsedLogo) {
        const savedFile = writeSafeBrandingFile(
          user.organizationId,
          'logo',
          parsedLogo.buffer,
          parsedLogo.mimeType
        );
        if (nextLogoLocalFile && nextLogoLocalFile !== savedFile) {
          oldLogoFileToRemove = nextLogoLocalFile;
        }
        nextLogoData = parsedLogo.dataUri;
        nextLogoMime = parsedLogo.mimeType;
        nextLogoLocalFile = savedFile;
        nextLogoStoragePath = `organizations/${user.organizationId}/branding/${savedFile}`;
      }

      let nextFaviconData = existing?.faviconData || '';
      let nextFaviconMime = existing?.faviconMimeType || '';
      let nextFaviconLocalFile = existing?.faviconLocalFile || '';
      let nextFaviconStoragePath = existing?.faviconStoragePath || '';
      let oldFaviconFileToRemove = '';

      if (removeFavicon) {
        oldFaviconFileToRemove = nextFaviconLocalFile;
        nextFaviconData = '';
        nextFaviconMime = '';
        nextFaviconLocalFile = '';
        nextFaviconStoragePath = '';
      } else if (parsedFavicon) {
        const savedFile = writeSafeBrandingFile(
          user.organizationId,
          'favicon',
          parsedFavicon.buffer,
          parsedFavicon.mimeType
        );
        if (nextFaviconLocalFile && nextFaviconLocalFile !== savedFile) {
          oldFaviconFileToRemove = nextFaviconLocalFile;
        }
        nextFaviconData = parsedFavicon.dataUri;
        nextFaviconMime = parsedFavicon.mimeType;
        nextFaviconLocalFile = savedFile;
        nextFaviconStoragePath = `organizations/${user.organizationId}/branding/${savedFile}`;
      }

      const now = new Date();
      if (existing) {
        await db
          .update(brandingSettings)
          .set({
            websiteName,
            instituteName,
            shortName,
            browserTabTitle,
            logoData: nextLogoData,
            logoMimeType: nextLogoMime,
            logoStoragePath: nextLogoStoragePath,
            logoLocalFile: nextLogoLocalFile,
            faviconData: nextFaviconData,
            faviconMimeType: nextFaviconMime,
            faviconStoragePath: nextFaviconStoragePath,
            faviconLocalFile: nextFaviconLocalFile,
            primaryColor,
            secondaryColor,
            updatedByUserId: user.id,
            updatedAt: now,
          })
          .where(eq(brandingSettings.id, existing.id));
      } else {
        await db.insert(brandingSettings).values({
          organizationId: user.organizationId,
          websiteName,
          instituteName,
          shortName,
          browserTabTitle,
          logoData: nextLogoData,
          logoMimeType: nextLogoMime,
          logoStoragePath: nextLogoStoragePath,
          logoLocalFile: nextLogoLocalFile,
          faviconData: nextFaviconData,
          faviconMimeType: nextFaviconMime,
          faviconStoragePath: nextFaviconStoragePath,
          faviconLocalFile: nextFaviconLocalFile,
          primaryColor,
          secondaryColor,
          updatedByUserId: user.id,
          createdAt: now,
          updatedAt: now,
        });
      }

      // Keep organization display name in sync when admin saves a real institute name.
      const [updatedOrg] = await db
        .update(organizations)
        .set({ name: instituteName, updatedAt: now })
        .where(eq(organizations.id, user.organizationId))
        .returning();

      if (oldLogoFileToRemove) removeSafeBrandingFile(oldLogoFileToRemove);
      if (oldFaviconFileToRemove) removeSafeBrandingFile(oldFaviconFileToRemove);

      await logActivity({
        organizationId: user.organizationId,
        userId: user.id,
        userName: user.fullName,
        action: 'Updated website branding',
        entityType: 'branding',
        entityId: user.organizationId,
        referenceText: `${websiteName} (${instituteName})`,
        details: {
          primaryColor,
          secondaryColor,
          hasLogo: Boolean(nextLogoData || nextLogoLocalFile),
          hasFavicon: Boolean(nextFaviconData || nextFaviconLocalFile),
        },
      });

      void recordSecurityEvent({
        organizationId: user.organizationId,
        userId: user.id,
        email: user.email,
        eventType: 'branding_updated',
        severity: 'info',
        req,
        details: { websiteName, instituteName },
      });

      const branding = getPublicBrandingSync(user.organizationId);
      const cloudSyncAttempted = Boolean(req.headers['x-firebase-id-token']);
      return res.json({ branding, organization: updatedOrg, cloudSyncAttempted });
    } catch (err) {
      if (err instanceof ValidationError) {
        return res.status(err.status).json({ error: err.message });
      }
      console.error('Update branding error:', err);
      return res.status(500).json({ error: 'Failed to save branding settings' });
    }
  }
);

// Admin-only removal of logo or favicon asset.
router.delete(
  '/asset/:kind',
  requireAuth,
  requireRole('admin'),
  sensitiveMutationLimiter,
  async (req: AuthRequest, res) => {
    try {
      const kind = req.params.kind;
      if (kind !== 'logo' && kind !== 'favicon') {
        return res.status(400).json({ error: 'Invalid branding asset type' });
      }
      const user = req.authUser!;
      const [existing] = await db
        .select()
        .from(brandingSettings)
        .where(eq(brandingSettings.organizationId, user.organizationId))
        .limit(1);

      if (existing) {
        const oldFile = kind === 'logo' ? existing.logoLocalFile : existing.faviconLocalFile;
        await db
          .update(brandingSettings)
          .set(
            kind === 'logo'
              ? {
                  logoData: '',
                  logoMimeType: '',
                  logoStoragePath: '',
                  logoLocalFile: '',
                  updatedByUserId: user.id,
                  updatedAt: new Date(),
                }
              : {
                  faviconData: '',
                  faviconMimeType: '',
                  faviconStoragePath: '',
                  faviconLocalFile: '',
                  updatedByUserId: user.id,
                  updatedAt: new Date(),
                }
          )
          .where(eq(brandingSettings.id, existing.id));
        if (oldFile) removeSafeBrandingFile(oldFile);
      }

      const branding = getPublicBrandingSync(user.organizationId);
      return res.json({ branding });
    } catch (err) {
      console.error('Delete branding asset error:', err);
      return res.status(500).json({ error: 'Failed to remove branding asset' });
    }
  }
);

export default router;
