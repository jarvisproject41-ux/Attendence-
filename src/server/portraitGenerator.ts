export type PortraitGender = 'Male' | 'Female' | 'Other';

interface PortraitSpec {
  seedIndex: number;
  gender: PortraitGender;
}

const BACKGROUNDS: Array<[string, string]> = [
  ['#E8F0FE', '#D2E3FC'],
  ['#E6F7F2', '#C6EFE2'],
  ['#FFF4E5', '#FDE2BF'],
  ['#F1ECFE', '#DFD3FC'],
  ['#FCECF2', '#F9D3E1'],
  ['#E6F4FA', '#C7E7F5'],
  ['#EEF7E8', '#D7ECCB'],
  ['#FDF2E9', '#F8DEC9'],
];

const SKIN_TONES: Array<{ base: string; shade: string; blush: string }> = [
  { base: '#F4C7A1', shade: '#E2AC82', blush: '#E9968A' },
  { base: '#E9B489', shade: '#D4986B', blush: '#DF8A7E' },
  { base: '#DBA072', shade: '#C28456', blush: '#D17C6E' },
  { base: '#C78758', shade: '#AD6D40', blush: '#BC6B5D' },
  { base: '#AD6F44', shade: '#925831', blush: '#9E5A4C' },
  { base: '#8F5733', shade: '#744222', blush: '#844B3D' },
];

const HAIR_COLORS = ['#1C1917', '#29201B', '#3A281E', '#14171F', '#4A3123'];

const OUTFIT_COLORS: Array<{ shirt: string; collar: string; tie: string }> = [
  { shirt: '#2E4C80', collar: '#FFFFFF', tie: '#5B8DEF' },
  { shirt: '#1E5B53', collar: '#FFFFFF', tie: '#55BFA5' },
  { shirt: '#3B4268', collar: '#F8FAFC', tie: '#818CF8' },
  { shirt: '#5B3A63', collar: '#FFFFFF', tie: '#A78BFA' },
  { shirt: '#2A4D69', collar: '#FFFFFF', tie: '#60A5FA' },
  { shirt: '#4B5563', collar: '#F9FAFB', tie: '#F59E0B' },
];

function renderMaleHair(styleIdx: number, hairColor: string): string {
  switch (styleIdx % 5) {
    case 0:
      // Side-part neat schoolboy cut
      return `
        <path d="M68 104 C66 64, 92 44, 122 44 C154 44, 174 64, 172 104 C166 84, 150 74, 128 74 C106 74, 86 80, 68 104 Z" fill="${hairColor}"/>
        <path d="M90 54 Q120 68 158 64" stroke="${hairColor}" stroke-width="5" stroke-linecap="round" fill="none"/>
      `;
    case 1:
      // Curly textured top
      return `
        <path d="M68 105 C64 78, 76 52, 96 46 C112 38, 134 38, 148 46 C168 54, 176 78, 172 105 C166 86, 154 78, 120 78 C86 78, 74 86, 68 105 Z" fill="${hairColor}"/>
        <circle cx="88" cy="58" r="13" fill="${hairColor}"/>
        <circle cx="108" cy="49" r="14" fill="${hairColor}"/>
        <circle cx="132" cy="49" r="14" fill="${hairColor}"/>
        <circle cx="152" cy="58" r="13" fill="${hairColor}"/>
      `;
    case 2:
      // Classic short crop
      return `
        <path d="M70 102 C69 62, 92 46, 120 46 C148 46, 171 62, 170 102 C164 80, 146 72, 120 72 C94 72, 76 80, 70 102 Z" fill="${hairColor}"/>
      `;
    case 3:
      // Swept-up modern wave
      return `
        <path d="M69 104 C65 68, 86 40, 124 40 C156 40, 174 62, 171 104 C164 82, 148 68, 124 68 C100 68, 80 80, 69 104 Z" fill="${hairColor}"/>
        <path d="M84 64 Q122 44 156 62" stroke="#FFFFFF" stroke-opacity="0.12" stroke-width="3" fill="none"/>
      `;
    default:
      // Neat parted fringe
      return `
        <path d="M69 104 C68 62, 90 45, 120 45 C150 45, 172 62, 171 104 C164 86, 144 74, 118 76 C94 78, 76 88, 69 104 Z" fill="${hairColor}"/>
      `;
  }
}

function renderFemaleHair(styleIdx: number, hairColor: string, accentColor: string): string {
  switch (styleIdx % 5) {
    case 0:
      // Long sleek hair behind shoulders + neat parted bangs
      return `
        <path d="M62 110 C60 62, 86 42, 120 42 C154 42, 180 62, 178 110 L182 192 C166 196, 156 186, 156 172 L156 105 C144 82, 130 74, 120 74 C110 74, 96 82, 84 105 L84 172 C84 186, 74 196, 58 192 Z" fill="${hairColor}"/>
        <path d="M72 94 C84 72, 102 64, 120 70 C138 64, 156 72, 168 94 C154 80, 138 74, 120 78 C102 74, 86 80, 72 94 Z" fill="${hairColor}"/>
      `;
    case 1:
      // Neat twin braids with ribbons
      return `
        <path d="M66 106 C64 60, 88 42, 120 42 C152 42, 176 60, 174 106 C162 82, 142 74, 120 76 C98 74, 78 82, 66 106 Z" fill="${hairColor}"/>
        <rect x="64" y="114" width="16" height="62" rx="8" fill="${hairColor}"/>
        <rect x="160" y="114" width="16" height="62" rx="8" fill="${hairColor}"/>
        <rect x="62" y="164" width="20" height="6" rx="3" fill="${accentColor}"/>
        <rect x="158" y="164" width="20" height="6" rx="3" fill="${accentColor}"/>
      `;
    case 2:
      // Classic bob cut
      return `
        <path d="M62 118 C60 60, 88 42, 120 42 C152 42, 180 60, 178 118 C178 148, 166 164, 152 164 L152 104 C144 82, 130 74, 120 74 C110 74, 96 82, 88 104 L88 164 C74 164, 62 148, 62 118 Z" fill="${hairColor}"/>
      `;
    case 3:
      // High ponytail + hairband
      return `
        <ellipse cx="152" cy="54" rx="22" ry="26" fill="${hairColor}"/>
        <path d="M148 56 C172 62, 184 96, 176 138 C166 128, 160 100, 148 74 Z" fill="${hairColor}"/>
        <path d="M68 104 C66 62, 90 44, 120 44 C150 44, 174 62, 172 104 C160 80, 142 72, 120 72 C98 72, 80 80, 68 104 Z" fill="${hairColor}"/>
        <path d="M74 82 Q120 56 166 82" stroke="${accentColor}" stroke-width="5" stroke-linecap="round" fill="none"/>
      `;
    default:
      // Wavy shoulder-length hair + hair clip
      return `
        <path d="M62 112 C58 62, 86 42, 120 42 C154 42, 182 62, 178 112 C180 144, 172 174, 156 184 L154 104 C142 82, 132 74, 120 74 C108 74, 98 82, 86 104 L84 184 C68 174, 60 144, 62 112 Z" fill="${hairColor}"/>
        <rect x="142" y="76" width="16" height="5" rx="2.5" transform="rotate(-14 142 76)" fill="${accentColor}"/>
      `;
  }
}

export function buildStudentPortraitDataUri({ seedIndex, gender }: PortraitSpec): string {
  const bg = BACKGROUNDS[seedIndex % BACKGROUNDS.length];
  const skin = SKIN_TONES[(seedIndex * 3 + 1) % SKIN_TONES.length];
  const hairColor = HAIR_COLORS[(seedIndex * 2) % HAIR_COLORS.length];
  const outfit = OUTFIT_COLORS[(seedIndex * 5 + 2) % OUTFIT_COLORS.length];
  const hasGlasses = seedIndex % 4 === 1;
  const hairVariant = Math.floor(seedIndex / 2);

  const hairBack =
    gender === 'Female'
      ? renderFemaleHair(hairVariant, hairColor, outfit.tie)
      : renderMaleHair(hairVariant, hairColor);

  const glassesSvg = hasGlasses
    ? `
      <g stroke="#263247" stroke-width="2.4" fill="none">
        <rect x="85" y="102" width="28" height="20" rx="6" fill="#FFFFFF" fill-opacity="0.14"/>
        <rect x="127" y="102" width="28" height="20" rx="6" fill="#FFFFFF" fill-opacity="0.14"/>
        <line x1="113" y1="111" x2="127" y2="111"/>
      </g>
    `
    : '';

  const smileWidth = seedIndex % 3 === 0 ? 'M106 139 Q120 150 134 139' : 'M108 140 Q120 148 132 140';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">
    <defs>
      <linearGradient id="bg${seedIndex}" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="${bg[0]}"/>
        <stop offset="100%" stop-color="${bg[1]}"/>
      </linearGradient>
    </defs>
    <rect width="240" height="240" fill="url(#bg${seedIndex})"/>
    <circle cx="120" cy="116" r="94" fill="#FFFFFF" fill-opacity="0.32"/>

    <!-- Uniform Shoulders -->
    <path d="M36 240 C40 186, 76 168, 120 168 C164 168, 200 186, 204 240 Z" fill="${outfit.shirt}"/>
    <!-- Shirt Collar & Tie -->
    <path d="M98 168 L120 198 L142 168 Z" fill="${outfit.collar}"/>
    <path d="M115 186 L125 186 L129 224 L120 234 L111 224 Z" fill="${outfit.tie}"/>
    <path d="M96 168 L112 192 L90 186 Z" fill="${outfit.collar}" opacity="0.95"/>
    <path d="M144 168 L128 192 L150 186 Z" fill="${outfit.collar}" opacity="0.95"/>

    <!-- Neck -->
    <rect x="105" y="146" width="30" height="32" rx="12" fill="${skin.shade}"/>

    <!-- Back Hair (for long styles) -->
    ${gender === 'Female' ? hairBack : ''}

    <!-- Ears -->
    <circle cx="72" cy="116" r="10" fill="${skin.shade}"/>
    <circle cx="168" cy="116" r="10" fill="${skin.shade}"/>

    <!-- Head / Face -->
    <path d="M74 106 C74 70, 96 56, 120 56 C144 56, 166 70, 166 106 C166 138, 146 160, 120 160 C94 160, 74 138, 74 106 Z" fill="${skin.base}"/>

    <!-- Subtle Cheeks -->
    <ellipse cx="90" cy="126" rx="9" ry="5" fill="${skin.blush}" fill-opacity="0.35"/>
    <ellipse cx="150" cy="126" rx="9" ry="5" fill="${skin.blush}" fill-opacity="0.35"/>

    <!-- Eyebrows -->
    <path d="M90 99 Q100 94 110 98" stroke="${hairColor}" stroke-width="3" stroke-linecap="round" fill="none"/>
    <path d="M130 98 Q140 94 150 99" stroke="${hairColor}" stroke-width="3" stroke-linecap="round" fill="none"/>

    <!-- Eyes -->
    <ellipse cx="100" cy="112" rx="5.2" ry="5.6" fill="#1F2937"/>
    <ellipse cx="140" cy="112" rx="5.2" ry="5.6" fill="#1F2937"/>
    <circle cx="98.4" cy="110.2" r="1.7" fill="#FFFFFF"/>
    <circle cx="138.4" cy="110.2" r="1.7" fill="#FFFFFF"/>

    <!-- Nose -->
    <path d="M120 112 L117 125 Q120 128 124 126" stroke="${skin.shade}" stroke-width="2.4" stroke-linecap="round" fill="none"/>

    <!-- Smile -->
    <path d="${smileWidth}" stroke="#7C3F36" stroke-width="3" stroke-linecap="round" fill="none"/>

    <!-- Glasses -->
    ${glassesSvg}

    <!-- Front / Male Hair -->
    ${gender !== 'Female' ? hairBack : ''}
  </svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}
