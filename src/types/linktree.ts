// Link tree (/l/<slug>) types — shared by the browser and the server
// (server/linktree.ts, server/_shared/linktree.ts). API objects are camelCase;
// D1 columns are snake_case (migrations/0005_linktree_remaster.sql).

export type AvatarShape = "circle" | "rounded" | "hexagon" | "square";
export type AvatarBorderStyle = "solid" | "dashed" | "dotted" | "double" | "none";
export type AvatarGlowEffect = "static" | "pulse" | "rainbow";
export type ParticleMode = "none" | "floating" | "snow" | "stars" | "bubbles";
export type BackgroundType = "color" | "gradient" | "image" | "video";
export type LinkItemType = "link" | "social_bar" | "header" | "embed" | "product_card";
export type ButtonVariant = "glass" | "solid" | "outline" | "gradient" | "neon";
export type AnimationEffect = "none" | "pulse" | "bounce" | "shake" | "glow" | "float" | "wiggle";

/**
 * Who sees a profile (when published):
 * public — anyone, listed/indexable · unlisted — anyone with the link, noindex ·
 * members — signed-in users · private — the owner and editors only.
 */
export type LinkVisibility = "public" | "unlisted" | "members" | "private";

/** Site roles, highest first (mirrors ROLE_HIERARCHY in AuthContext). */
export type SiteRole = "owner" | "admin" | "moderator" | "reseller" | "hightxcrew" | "vip" | "user";

export interface AvatarStyle {
  borderColor: string;
  /** px, 0–12 */
  borderWidth: number;
  borderStyle: AvatarBorderStyle;
  shape: AvatarShape;
  glow: boolean;
  glowColor: string;
  glowEffect: AvatarGlowEffect;
}

export interface TitleEffects {
  typewriter: boolean;
  /** Re-type the title forever (typewriter only). */
  loop: boolean;
  /** Both set → gradient title text. */
  gradientFrom: string;
  gradientTo: string;
}

/** Page colours. Colours are CSS hex / rgb() / hsl() strings; "" = use the site theme. */
export interface ThemeConfig {
  primary: string;
  background: string;
  text: string;
  /** Opacity of the glass cards, 0–1. */
  glassOpacity: number;
  /** For bgType "gradient". */
  gradientFrom: string;
  gradientTo: string;
  /** Degrees, 0–360. */
  gradientAngle: number;
}

export interface MusicConfig {
  /** R2 media URL ("" = no music). */
  url: string;
  title: string;
  artist: string;
  coverUrl: string;
  /** Seconds into the track to start from. */
  startTime: number;
  autoplay: boolean;
}

export interface ButtonStyle {
  variant: ButtonVariant;
  /** px, 0–32 */
  radius: number;
  color: string;
  textColor: string;
}

/** Per-type extras stored in link_items.config. */
export interface LinkItemConfig {
  /** social_bar: the icons shown in the bar. */
  socials?: { platform: string; url: string; iconUrl?: string }[];
  /** product_card: store product id (rendered from site settings). */
  productId?: string;
  /** embed: iframe height in px. */
  embedHeight?: number;
}

export interface LinkItem {
  id: string;
  profileId: string;
  type: LinkItemType;
  title: string;
  /** Target URL; "" for headers. Embeds must be https. */
  url: string;
  /** Emoji icon (legacy pages use these). */
  icon: string;
  iconUrl: string;
  buttonStyle: Partial<ButtonStyle>;
  animationEffect: AnimationEffect;
  config: LinkItemConfig;
  position: number;
  clicksCount: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface LinkProfile {
  id: string;
  slug: string;
  ownerId: string;
  name: string;
  description: string;
  avatarUrl: string;
  avatarStyle: AvatarStyle;
  titleEffects: TitleEffects;
  particles: ParticleMode;
  bgType: BackgroundType;
  /** Image for bgType "image", poster for "video". */
  bgImageUrl: string;
  bgVideoUrl: string;
  bgMusic: MusicConfig;
  theme: ThemeConfig;
  presetTheme: string;
  ogTitle: string;
  ogDescription: string;
  ogImageUrl: string;
  published: boolean;
  visibility: LinkVisibility;
  /** Besides the owner, users at or above this role may edit (never below "hightxcrew"). */
  minEditRole: SiteRole;
  viewCount: number;
  totalClicks: number;
  createdAt: string;
  updatedAt: string;
}

/** A profile with its items, as returned by the API. */
export interface LinkProfileWithItems extends LinkProfile {
  items: LinkItem[];
}

/** Editable profile fields (create / update). Nested style objects merge field by field. */
export type LinkProfileInput = Partial<
  Omit<LinkProfile, "id" | "ownerId" | "viewCount" | "totalClicks" | "createdAt" | "updatedAt" |
    "avatarStyle" | "titleEffects" | "bgMusic" | "theme">
> & {
  avatarStyle?: Partial<AvatarStyle>;
  titleEffects?: Partial<TitleEffects>;
  bgMusic?: Partial<MusicConfig>;
  theme?: Partial<ThemeConfig>;
  /** Admins only: transfer the page. */
  ownerId?: string;
};

/** Editable item fields (create / update). */
export type LinkItemInput = Partial<
  Omit<LinkItem, "id" | "profileId" | "clicksCount" | "createdAt" | "updatedAt">
>;

export interface LinkDailyStat {
  day: string;
  views: number;
  clicks: number;
}
