import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  ImagePlus,
  Monitor,
  Palette,
  RotateCcw,
  Save,
  Smartphone,
  Trash2,
  Undo2,
} from 'lucide-react';
import { apiRequest } from '../lib/api.ts';
import {
  applyBrandingToDocument,
  BrandMark,
  DEFAULT_BRANDING,
  normalizeBranding,
  useBranding,
} from '../lib/branding.tsx';
import type { BrandingSettings, OrganizationInfo } from '../types.ts';

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const LOGO_MAX_DIMENSION = 320;
const LOGO_MAX_BYTES = 260 * 1024;
const FAVICON_MAX_DIMENSION = 128;
const FAVICON_MAX_BYTES = 55 * 1024;

function dataUriByteLength(dataUri: string): number {
  const commaIdx = dataUri.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUri.slice(commaIdx + 1) : dataUri;
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

async function compressImageFileToDataUri(
  file: File,
  maxDimension: number,
  maxBytes: number
): Promise<string> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) {
    throw new Error('Please upload a PNG, JPEG, or WEBP image (SVG files are not permitted).');
  }
  if (file.size > 6 * 1024 * 1024) {
    throw new Error('Image file is too large. Please select an image under 6 MB.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image file.'));
      el.src = objectUrl;
    });

    const sourceW = Math.max(1, img.naturalWidth || img.width || maxDimension);
    const sourceH = Math.max(1, img.naturalHeight || img.height || maxDimension);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image processing is unavailable in this browser.');

    const scaleFactors = [1, 0.75, 0.56];
    const webpQualities = [0.9, 0.82, 0.72, 0.6];
    const jpegQualities = [0.9, 0.82, 0.72, 0.6];

    for (const factor of scaleFactors) {
      const dimLimit = Math.max(48, Math.round(maxDimension * factor));
      const scale = Math.min(1, dimLimit / Math.max(sourceW, sourceH));
      const targetW = Math.max(16, Math.round(sourceW * scale));
      const targetH = Math.max(16, Math.round(sourceH * scale));

      canvas.width = targetW;
      canvas.height = targetH;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.clearRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);

      // Prefer PNG to keep sharp transparent edges
      const pngUri = canvas.toDataURL('image/png');
      if (dataUriByteLength(pngUri) <= maxBytes) {
        return pngUri;
      }

      // Next try WEBP (also preserves transparency)
      for (const quality of webpQualities) {
        const webpUri = canvas.toDataURL('image/webp', quality);
        if (webpUri.startsWith('data:image/webp;') && dataUriByteLength(webpUri) <= maxBytes) {
          return webpUri;
        }
      }

      // Finally try JPEG over a clean white background so transparent logos never turn black
      ctx.save();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.restore();

      for (const quality of jpegQualities) {
        const jpegUri = canvas.toDataURL('image/jpeg', quality);
        if (jpegUri.startsWith('data:image/jpeg;') && dataUriByteLength(jpegUri) <= maxBytes) {
          return jpegUri;
        }
      }
    }

    throw new Error(
      'Compressed image still exceeds the cloud-sync size limit. Please choose a simpler or smaller image.'
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface WebsiteBrandingSectionProps {
  onOrganizationUpdated?: (org: OrganizationInfo) => void;
}

export const WebsiteBrandingSection: React.FC<WebsiteBrandingSectionProps> = ({
  onOrganizationUpdated,
}) => {
  const { branding, setBranding } = useBranding();

  const [websiteName, setWebsiteName] = useState(branding.websiteName);
  const [instituteName, setInstituteName] = useState(branding.instituteName);
  const [shortName, setShortName] = useState(branding.shortName);
  const [browserTabTitle, setBrowserTabTitle] = useState(branding.browserTabTitle);
  const [primaryColor, setPrimaryColor] = useState(branding.primaryColor);
  const [secondaryColor, setSecondaryColor] = useState(branding.secondaryColor);

  const [pendingLogoData, setPendingLogoData] = useState<string>('');
  const [removeLogo, setRemoveLogo] = useState(false);
  const [pendingFaviconData, setPendingFaviconData] = useState<string>('');
  const [removeFavicon, setRemoveFavicon] = useState(false);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const faviconInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setWebsiteName(branding.websiteName);
    setInstituteName(branding.instituteName);
    setShortName(branding.shortName);
    setBrowserTabTitle(branding.browserTabTitle);
    setPrimaryColor(branding.primaryColor);
    setSecondaryColor(branding.secondaryColor);
  }, [branding]);

  const effectiveLogoPreview = removeLogo ? '' : pendingLogoData || branding.logoUrl;
  const effectiveFaviconPreview = removeFavicon ? '' : pendingFaviconData || branding.faviconUrl;

  const hasUnsavedChanges = useMemo(() => {
    return (
      websiteName.trim() !== branding.websiteName ||
      instituteName.trim() !== branding.instituteName ||
      shortName.trim() !== branding.shortName ||
      browserTabTitle.trim() !== branding.browserTabTitle ||
      primaryColor.trim().toUpperCase() !== branding.primaryColor.toUpperCase() ||
      secondaryColor.trim().toUpperCase() !== branding.secondaryColor.toUpperCase() ||
      Boolean(pendingLogoData) ||
      (removeLogo && Boolean(branding.logoUrl)) ||
      Boolean(pendingFaviconData) ||
      (removeFavicon && Boolean(branding.faviconUrl))
    );
  }, [
    websiteName,
    instituteName,
    shortName,
    browserTabTitle,
    primaryColor,
    secondaryColor,
    pendingLogoData,
    removeLogo,
    pendingFaviconData,
    removeFavicon,
    branding,
  ]);

  const handleDiscard = () => {
    setWebsiteName(branding.websiteName);
    setInstituteName(branding.instituteName);
    setShortName(branding.shortName);
    setBrowserTabTitle(branding.browserTabTitle);
    setPrimaryColor(branding.primaryColor);
    setSecondaryColor(branding.secondaryColor);
    setPendingLogoData('');
    setRemoveLogo(false);
    setPendingFaviconData('');
    setRemoveFavicon(false);
    setFeedback(null);
  };

  const handleFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
    kind: 'logo' | 'favicon'
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setFeedback(null);
    try {
      const dataUri = await compressImageFileToDataUri(
        file,
        kind === 'logo' ? LOGO_MAX_DIMENSION : FAVICON_MAX_DIMENSION,
        kind === 'logo' ? LOGO_MAX_BYTES : FAVICON_MAX_BYTES
      );
      if (kind === 'logo') {
        setPendingLogoData(dataUri);
        setRemoveLogo(false);
      } else {
        setPendingFaviconData(dataUri);
        setRemoveFavicon(false);
      }
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to process image file.',
      });
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);

    const trimmedWeb = websiteName.trim();
    const trimmedInst = instituteName.trim();
    if (!trimmedWeb) {
      setFeedback({ type: 'error', text: 'School / Website Name is required.' });
      return;
    }
    if (!trimmedInst) {
      setFeedback({ type: 'error', text: 'Official School Name is required.' });
      return;
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(primaryColor.trim())) {
      setFeedback({
        type: 'error',
        text: 'Primary Theme Color must be a valid hex code (e.g. #5B8DEF).',
      });
      return;
    }
    if (!/^#[0-9A-Fa-f]{6}$/.test(secondaryColor.trim())) {
      setFeedback({
        type: 'error',
        text: 'Secondary Theme Color must be a valid hex code (e.g. #55BFA5).',
      });
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        websiteName: trimmedWeb,
        instituteName: trimmedInst,
        shortName: shortName.trim() || trimmedWeb.slice(0, 16),
        browserTabTitle: browserTabTitle.trim() || trimmedWeb,
        primaryColor: primaryColor.trim().toUpperCase(),
        secondaryColor: secondaryColor.trim().toUpperCase(),
      };
      if (pendingLogoData) payload.logoData = pendingLogoData;
      if (removeLogo) payload.removeLogo = true;
      if (pendingFaviconData) payload.faviconData = pendingFaviconData;
      if (removeFavicon) payload.removeFavicon = true;

      const res = await apiRequest<{
        branding: BrandingSettings;
        organization?: OrganizationInfo;
        cloudSyncAttempted?: boolean;
      }>('/api/branding', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });

      const normalized = normalizeBranding(res.branding);
      setBranding(normalized);
      applyBrandingToDocument(normalized);
      setPendingLogoData('');
      setPendingFaviconData('');
      setRemoveLogo(false);
      setRemoveFavicon(false);
      if (res.organization && onOrganizationUpdated) {
        onOrganizationUpdated(res.organization);
      }
      setFeedback({
        type: 'success',
        text: res.cloudSyncAttempted
          ? 'Branding settings saved permanently to the database and synced to cloud. Your logo and school name will remain after refresh, logout, and redeploy.'
          : 'Branding settings saved to the database. Sign in with Google once (or click Sync Now in Cloud Database below) to back them up to the cloud for future redeployments.',
      });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to save branding settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const previewBranding: BrandingSettings = {
    websiteName: websiteName.trim() || DEFAULT_BRANDING.websiteName,
    instituteName: instituteName.trim() || DEFAULT_BRANDING.instituteName,
    shortName: shortName.trim() || DEFAULT_BRANDING.shortName,
    browserTabTitle: browserTabTitle.trim() || DEFAULT_BRANDING.browserTabTitle,
    logoUrl: effectiveLogoPreview,
    faviconUrl: effectiveFaviconPreview,
    hasLogo: Boolean(effectiveLogoPreview),
    hasFavicon: Boolean(effectiveFaviconPreview),
    primaryColor: /^#[0-9A-Fa-f]{6}$/.test(primaryColor)
      ? primaryColor
      : DEFAULT_BRANDING.primaryColor,
    secondaryColor: /^#[0-9A-Fa-f]{6}$/.test(secondaryColor)
      ? secondaryColor
      : DEFAULT_BRANDING.secondaryColor,
    updatedAt: null,
  };

  const loginPreviewSubtitle =
    previewBranding.websiteName === previewBranding.instituteName
      ? 'School Attendance & Verification'
      : previewBranding.instituteName;

  const previewTabIcon = effectiveFaviconPreview || effectiveLogoPreview;

  return (
    <section id="branding-settings" className="dp-card p-6 space-y-5 scroll-mt-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl brand-bg-primary-soft brand-text-primary flex items-center justify-center shrink-0">
            <Palette className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-display font-semibold text-[#263247]">
              Branding Settings
            </h2>
            <p className="text-xs text-[#6B7A90]">
              Upload your official school logo, edit the school name, and preview changes before saving. Updates apply across Admin, Teacher, Student, Login, QR Pass, and Mobile views.
            </p>
          </div>
        </div>
        <span className="text-[11px] font-medium px-2.5 py-1 rounded-md bg-[#F2F6FC] text-[#4C5C74] border border-[#E5ECF8]">
          Admin Only
        </span>
      </div>

      {/* Live Preview (Before Saving) */}
      <div className="rounded-xl border border-[#DCE5F4] bg-[#F8FAFF] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#263247]">
            <Eye className="w-3.5 h-3.5 text-[#5B8DEF]" />
            <span>Live Preview (Before Saving)</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasUnsavedChanges && (
              <span className="text-[11px] font-medium px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                Unsaved preview — click Save Branding Settings to apply
              </span>
            )}
            <div className="flex items-center gap-1.5">
              <input
                type="color"
                readOnly
                tabIndex={-1}
                aria-label={`Primary color ${previewBranding.primaryColor}`}
                value={previewBranding.primaryColor}
                className="w-5 h-5 rounded border border-black/10 pointer-events-none bg-transparent p-0"
              />
              <input
                type="color"
                readOnly
                tabIndex={-1}
                aria-label={`Secondary color ${previewBranding.secondaryColor}`}
                value={previewBranding.secondaryColor}
                className="w-5 h-5 rounded border border-black/10 pointer-events-none bg-transparent p-0"
              />
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          {/* Desktop Sidebar / Header */}
          <div className="rounded-xl border border-[#E5ECF8] bg-white p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[10.5px] font-medium uppercase tracking-wide text-[#6B7A90]">
              <Monitor className="w-3 h-3" />
              <span>Sidebar / Header</span>
            </div>
            <div className="flex items-center gap-2.5 min-w-0 pt-0.5">
              <BrandMark
                size="md"
                brandingOverride={previewBranding}
                logoPreviewUrl={effectiveLogoPreview}
              />
              <div className="min-w-0">
                <div className="text-xs font-display font-bold text-[#263247] truncate">
                  {previewBranding.websiteName}
                </div>
                <div className="text-[11px] text-[#6B7A90] truncate">
                  {previewBranding.instituteName}
                </div>
              </div>
            </div>
          </div>

          {/* Mobile View */}
          <div className="rounded-xl border border-[#E5ECF8] bg-white p-3 space-y-2">
            <div className="flex items-center gap-1.5 text-[10.5px] font-medium uppercase tracking-wide text-[#6B7A90]">
              <Smartphone className="w-3 h-3" />
              <span>Mobile View</span>
            </div>
            <div className="max-w-[220px] rounded-lg border border-[#E5ECF8] bg-[#FCFDFE] px-2.5 py-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <BrandMark
                  size="sm"
                  brandingOverride={previewBranding}
                  logoPreviewUrl={effectiveLogoPreview}
                />
                <span className="text-xs font-display font-semibold text-[#263247] truncate">
                  {previewBranding.websiteName}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 shrink-0" aria-hidden="true">
                <span className="w-3.5 h-0.5 bg-[#6B7A90] rounded" />
                <span className="w-3.5 h-0.5 bg-[#6B7A90] rounded" />
                <span className="w-3.5 h-0.5 bg-[#6B7A90] rounded" />
              </div>
            </div>
          </div>

          {/* Login Page & Browser Tab */}
          <div className="rounded-xl border border-[#E5ECF8] bg-white p-3 space-y-2">
            <div className="flex items-center gap-1.5 rounded-md bg-[#F2F6FC] border border-[#E5ECF8] px-2 py-1 min-w-0">
              {previewTabIcon ? (
                <img
                  src={previewTabIcon}
                  alt=""
                  className="w-3.5 h-3.5 rounded-xs object-contain shrink-0"
                />
              ) : (
                <span className="w-3.5 h-3.5 rounded-xs bg-[#5B8DEF]/20 text-[#5B8DEF] text-[8px] font-bold flex items-center justify-center shrink-0">
                  {previewBranding.shortName.slice(0, 1).toUpperCase() || 'P'}
                </span>
              )}
              <span className="text-[10.5px] text-[#4C5C74] truncate">
                {previewBranding.browserTabTitle}
              </span>
            </div>
            <div className="flex items-center gap-2.5 min-w-0">
              <BrandMark
                size="lg"
                brandingOverride={previewBranding}
                logoPreviewUrl={effectiveLogoPreview}
              />
              <div className="min-w-0">
                <div className="text-xs font-display font-bold text-[#263247] truncate">
                  Sign in to {previewBranding.websiteName}
                </div>
                <div className="text-[11px] text-[#6B7A90] truncate">{loginPreviewSubtitle}</div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <form onSubmit={handleSave} className="space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-[#4C5C74]">School / Website Name *</span>
            <input
              type="text"
              value={websiteName}
              onChange={(e) => setWebsiteName(e.target.value)}
              maxLength={100}
              required
              placeholder="e.g. Sunrise Public School"
              className="w-full rounded-xl border border-[#DCE5F4] bg-white px-3.5 py-2 text-sm text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-[#4C5C74]">Official School Name *</span>
            <input
              type="text"
              value={instituteName}
              onChange={(e) => setInstituteName(e.target.value)}
              maxLength={140}
              required
              placeholder="e.g. Sunrise Public School, Kolkata"
              className="w-full rounded-xl border border-[#DCE5F4] bg-white px-3.5 py-2 text-sm text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-[#4C5C74]">Short Name</span>
            <input
              type="text"
              value={shortName}
              onChange={(e) => setShortName(e.target.value)}
              maxLength={30}
              placeholder="e.g. SPS"
              className="w-full rounded-xl border border-[#DCE5F4] bg-white px-3.5 py-2 text-sm text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-[#4C5C74]">Browser Tab Title</span>
            <input
              type="text"
              value={browserTabTitle}
              onChange={(e) => setBrowserTabTitle(e.target.value)}
              maxLength={120}
              placeholder="e.g. Sunrise Public School — Attendance"
              className="w-full rounded-xl border border-[#DCE5F4] bg-white px-3.5 py-2 text-sm text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
            />
          </label>
        </div>

        {/* Logo & Favicon uploads */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-[#E5ECF8] p-4 space-y-3 bg-[#FCFDFE]">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#263247]">School Logo</div>
                <div className="text-[11px] text-[#6B7A90]">
                  PNG, JPEG, or WEBP (auto-optimized for fast loading & cloud backup)
                </div>
              </div>
              <BrandMark
                size="lg"
                brandingOverride={previewBranding}
                logoPreviewUrl={effectiveLogoPreview}
              />
            </div>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void handleFileChange(e, 'logo')}
              className="hidden"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => logoInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DCE5F4] bg-white hover:bg-[#F3F7FE] text-xs font-medium text-[#263247]"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                {effectiveLogoPreview ? 'Change Logo' : 'Upload Logo'}
              </button>
              {effectiveLogoPreview && (
                <button
                  type="button"
                  onClick={() => {
                    setPendingLogoData('');
                    setRemoveLogo(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-medium text-rose-700"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove
                </button>
              )}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5ECF8] p-4 space-y-3 bg-[#FCFDFE]">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-semibold text-[#263247]">Browser Favicon</div>
                <div className="text-[11px] text-[#6B7A90]">
                  PNG, JPEG, or WEBP (64×64 or 128×128; uses school logo if blank)
                </div>
              </div>
              <div className="w-11 h-11 rounded-xl border border-[#E5ECF8] bg-white flex items-center justify-center overflow-hidden shrink-0">
                {effectiveFaviconPreview ? (
                  <img
                    src={effectiveFaviconPreview}
                    alt="Favicon preview"
                    className="w-7 h-7 object-contain"
                  />
                ) : (
                  <span className="text-[11px] font-medium text-[#8B99AE]">Auto</span>
                )}
              </div>
            </div>
            <input
              ref={faviconInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void handleFileChange(e, 'favicon')}
              className="hidden"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => faviconInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DCE5F4] bg-white hover:bg-[#F3F7FE] text-xs font-medium text-[#263247]"
              >
                <ImagePlus className="w-3.5 h-3.5" />
                {effectiveFaviconPreview ? 'Change Favicon' : 'Upload Favicon'}
              </button>
              {effectiveFaviconPreview && (
                <button
                  type="button"
                  onClick={() => {
                    setPendingFaviconData('');
                    setRemoveFavicon(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-medium text-rose-700"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Remove
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Theme colors */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#4C5C74]">Primary Theme Color</span>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Pick primary theme color"
                value={
                  /^#[0-9A-Fa-f]{6}$/.test(primaryColor)
                    ? primaryColor
                    : DEFAULT_BRANDING.primaryColor
                }
                onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
                className="w-10 h-10 rounded-lg border border-[#DCE5F4] bg-white cursor-pointer p-0.5"
              />
              <input
                type="text"
                value={primaryColor}
                onChange={(e) => setPrimaryColor(e.target.value.toUpperCase())}
                maxLength={7}
                placeholder="#5B8DEF"
                className="flex-1 rounded-xl border border-[#DCE5F4] bg-white px-3.5 py-2 text-sm font-mono text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#4C5C74]">Secondary Theme Color</span>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label="Pick secondary theme color"
                value={
                  /^#[0-9A-Fa-f]{6}$/.test(secondaryColor)
                    ? secondaryColor
                    : DEFAULT_BRANDING.secondaryColor
                }
                onChange={(e) => setSecondaryColor(e.target.value.toUpperCase())}
                className="w-10 h-10 rounded-lg border border-[#DCE5F4] bg-white cursor-pointer p-0.5"
              />
              <input
                type="text"
                value={secondaryColor}
                onChange={(e) => setSecondaryColor(e.target.value.toUpperCase())}
                maxLength={7}
                placeholder="#55BFA5"
                className="flex-1 rounded-xl border border-[#DCE5F4] bg-white px-3.5 py-2 text-sm font-mono text-[#263247] focus:outline-none focus:border-[#5B8DEF]"
              />
            </div>
          </div>
        </div>

        {feedback && (
          <div
            className={`rounded-xl px-3.5 py-2.5 text-xs font-medium flex items-start gap-2 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                : 'bg-rose-50 text-rose-700 border border-rose-200'
            }`}
          >
            {feedback.type === 'success' && <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setPrimaryColor(DEFAULT_BRANDING.primaryColor);
                setSecondaryColor(DEFAULT_BRANDING.secondaryColor);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#DCE5F4] bg-white hover:bg-[#F3F7FE] text-xs font-medium text-[#4C5C74]"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset Default Colors
            </button>
            {hasUnsavedChanges && (
              <button
                type="button"
                onClick={handleDiscard}
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#DCE5F4] bg-white hover:bg-[#F3F7FE] disabled:opacity-60 text-xs font-medium text-[#4C5C74]"
              >
                <Undo2 className="w-3.5 h-3.5" />
                Discard Changes
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#5B8DEF] hover:bg-[#4A7CE0] disabled:opacity-60 text-white text-sm font-medium shadow-sm transition-colors"
          >
            <Save className="w-4 h-4" />
            {saving ? 'Saving Branding...' : 'Save Branding Settings'}
          </button>
        </div>
      </form>
    </section>
  );
};
