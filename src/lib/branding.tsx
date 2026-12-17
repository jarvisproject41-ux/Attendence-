import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { BrandingSettings } from '../types.ts';

export const DEFAULT_BRANDING: BrandingSettings = {
  websiteName: 'Institute Portal',
  instituteName: 'Institute Portal',
  shortName: 'Portal',
  browserTabTitle: 'Institute Portal',
  logoUrl: '',
  faviconUrl: '',
  hasLogo: false,
  hasFavicon: false,
  primaryColor: '#5B8DEF',
  secondaryColor: '#55BFA5',
  updatedAt: null,
};

function sanitizeHex(hex: string | undefined, fallback: string): string {
  if (!hex || !/^#[0-9A-Fa-f]{6}$/.test(hex)) return fallback;
  return hex.toUpperCase();
}

function darkenHex(hex: string, ratio = 0.12): string {
  const clean = sanitizeHex(hex, '#5B8DEF').slice(1);
  const r = Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * (1 - ratio)));
  const g = Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * (1 - ratio)));
  const b = Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * (1 - ratio)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = sanitizeHex(hex, '#5B8DEF').slice(1);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function normalizeBranding(raw?: Partial<BrandingSettings> | null): BrandingSettings {
  if (!raw || typeof raw !== 'object') return DEFAULT_BRANDING;
  const websiteName =
    typeof raw.websiteName === 'string' && raw.websiteName.trim()
      ? raw.websiteName.trim()
      : DEFAULT_BRANDING.websiteName;
  const instituteName =
    typeof raw.instituteName === 'string' && raw.instituteName.trim()
      ? raw.instituteName.trim()
      : DEFAULT_BRANDING.instituteName;
  const shortName =
    typeof raw.shortName === 'string' && raw.shortName.trim()
      ? raw.shortName.trim()
      : websiteName.slice(0, 16) || DEFAULT_BRANDING.shortName;
  const browserTabTitle =
    typeof raw.browserTabTitle === 'string' && raw.browserTabTitle.trim()
      ? raw.browserTabTitle.trim()
      : websiteName;
  const primaryColor = sanitizeHex(raw.primaryColor, DEFAULT_BRANDING.primaryColor);
  const secondaryColor = sanitizeHex(raw.secondaryColor, DEFAULT_BRANDING.secondaryColor);

  const logoUrl =
    typeof raw.logoUrl === 'string' && raw.logoUrl.startsWith('/api/branding/asset/')
      ? raw.logoUrl
      : '';
  const faviconUrl =
    typeof raw.faviconUrl === 'string' && raw.faviconUrl.startsWith('/api/branding/asset/')
      ? raw.faviconUrl
      : '';

  return {
    websiteName,
    instituteName,
    shortName,
    browserTabTitle,
    logoUrl,
    faviconUrl,
    hasLogo: Boolean(raw.hasLogo && logoUrl),
    hasFavicon: Boolean(raw.hasFavicon && faviconUrl),
    primaryColor,
    secondaryColor,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

export function displayInstituteName(
  orgName: string | undefined | null,
  branding: BrandingSettings
): string {
  if (branding.instituteName && branding.instituteName !== DEFAULT_BRANDING.instituteName) {
    return branding.instituteName;
  }
  const cleaned = typeof orgName === 'string' ? orgName.trim() : '';
  if (cleaned && !/datapilot/i.test(cleaned)) {
    return cleaned;
  }
  return branding.instituteName || DEFAULT_BRANDING.instituteName;
}

export function brandFileSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return slug || 'portal';
}

export function applyBrandingToDocument(branding: BrandingSettings): void {
  if (typeof document === 'undefined') return;

  const root = document.documentElement;
  root.style.setProperty('--brand-primary', branding.primaryColor);
  root.style.setProperty('--brand-primary-hover', darkenHex(branding.primaryColor, 0.14));
  root.style.setProperty('--brand-primary-soft', hexToRgba(branding.primaryColor, 0.12));
  root.style.setProperty('--brand-secondary', branding.secondaryColor);
  root.style.setProperty('--brand-secondary-hover', darkenHex(branding.secondaryColor, 0.14));
  root.style.setProperty('--brand-secondary-soft', hexToRgba(branding.secondaryColor, 0.12));

  document.title = branding.browserTabTitle || branding.websiteName || DEFAULT_BRANDING.browserTabTitle;

  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) {
    ogTitle.setAttribute('content', document.title);
  }

  const iconHref = branding.faviconUrl || branding.logoUrl;
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (iconHref) {
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    if (link.href !== new URL(iconHref, window.location.origin).href) {
      link.href = iconHref;
    }
  } else if (link) {
    link.remove();
  }
}

interface BrandingContextValue {
  branding: BrandingSettings;
  loading: boolean;
  setBranding: (next: BrandingSettings) => void;
  refreshBranding: () => Promise<void>;
}

const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULT_BRANDING,
  loading: false,
  setBranding: () => {},
  refreshBranding: async () => {},
});

export const BrandingProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [branding, setBrandingState] = useState<BrandingSettings>(DEFAULT_BRANDING);
  const [loading, setLoading] = useState(true);

  const setBranding = useCallback((next: BrandingSettings) => {
    const normalized = normalizeBranding(next);
    setBrandingState(normalized);
    applyBrandingToDocument(normalized);
  }, []);

  const refreshBranding = useCallback(async () => {
    try {
      const res = await fetch('/api/branding', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = (await res.json()) as { branding?: Partial<BrandingSettings> };
      const normalized = normalizeBranding(data?.branding);
      setBrandingState(normalized);
      applyBrandingToDocument(normalized);
    } catch {
      // Keep neutral defaults if offline
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    applyBrandingToDocument(DEFAULT_BRANDING);
    void refreshBranding();
  }, [refreshBranding]);

  return (
    <BrandingContext.Provider value={{ branding, loading, setBranding, refreshBranding }}>
      {children}
    </BrandingContext.Provider>
  );
};

export function useBranding(): BrandingContextValue {
  return useContext(BrandingContext);
}

export const BrandMark: React.FC<{
  size?: 'sm' | 'md' | 'lg';
  brandingOverride?: BrandingSettings;
  logoPreviewUrl?: string;
  className?: string;
}> = ({ size = 'md', brandingOverride, logoPreviewUrl, className = '' }) => {
  const ctx = useBranding();
  const active = brandingOverride || ctx.branding;
  const [imgFailed, setImgFailed] = useState(false);
  const src = logoPreviewUrl !== undefined ? logoPreviewUrl : active.logoUrl;

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const boxSize =
    size === 'sm'
      ? 'w-7 h-7 sm:w-8 sm:h-8 rounded-lg text-xs'
      : size === 'lg'
        ? 'w-11 h-11 sm:w-12 sm:h-12 rounded-2xl text-base'
        : 'w-8 h-8 sm:w-9 sm:h-9 rounded-xl text-sm';

  if (src && !imgFailed) {
    return (
      <div
        className={`${boxSize} bg-white border border-[#E5ECF8] shadow-xs flex items-center justify-center overflow-hidden shrink-0 ${className}`}
      >
        <img
          src={src}
          alt={`${active.websiteName} logo`}
          className="w-full h-full object-contain p-0.5 sm:p-1"
          onError={() => setImgFailed(true)}
        />
      </div>
    );
  }

  const initials = (active.shortName || active.websiteName || 'IP')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('')
    .slice(0, 2) || 'IP';

  return (
    <div
      className={`${boxSize} bg-[#5B8DEF] text-white font-display font-bold flex items-center justify-center shrink-0 shadow-sm ${className}`}
      aria-hidden="true"
    >
      {initials}
    </div>
  );
};
