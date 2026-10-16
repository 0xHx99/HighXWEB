-- Link tree remaster: /l/<slug> pages as a profile + ordered items, instead of
-- one JSON blob per page (link_pages). Existing pages are copied over with the
-- same ids, so click logs and shared links keep working. link_pages is left in
-- place (read-only from now on) for rollback; drop it in a later migration.
--
-- JSON columns hold small style objects; their shapes are documented in
-- src/types/linktree.ts and validated by server/_shared/linktree.ts.

CREATE TABLE IF NOT EXISTS link_profiles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  avatar_style TEXT NOT NULL DEFAULT '{}',   -- AvatarStyle
  title_effects TEXT NOT NULL DEFAULT '{}',  -- TitleEffects
  particles TEXT NOT NULL DEFAULT 'none'
    CHECK (particles IN ('none', 'floating', 'snow', 'stars', 'bubbles')),
  bg_type TEXT NOT NULL DEFAULT 'color'
    CHECK (bg_type IN ('color', 'gradient', 'image', 'video')),
  bg_image_url TEXT NOT NULL DEFAULT '',     -- image, or poster for 'video'
  bg_video_url TEXT NOT NULL DEFAULT '',
  bg_music TEXT NOT NULL DEFAULT '{}',       -- MusicConfig
  theme_colors TEXT NOT NULL DEFAULT '{}',   -- ThemeConfig
  preset_theme TEXT NOT NULL DEFAULT '',
  og_title TEXT NOT NULL DEFAULT '',
  og_description TEXT NOT NULL DEFAULT '',
  og_image_url TEXT NOT NULL DEFAULT '',
  -- Permission levels
  published INTEGER NOT NULL DEFAULT 0,      -- 0 = draft (editors only)
  visibility TEXT NOT NULL DEFAULT 'public'
    CHECK (visibility IN ('public', 'unlisted', 'members', 'private')),
  min_edit_role TEXT NOT NULL DEFAULT 'admin', -- besides the owner, roles at/above this may edit
  -- Stats
  view_count INTEGER NOT NULL DEFAULT 0,
  total_clicks INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_lprof_owner ON link_profiles(owner_id);

CREATE TABLE IF NOT EXISTS link_items (
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES link_profiles(id) ON DELETE CASCADE,
  type TEXT NOT NULL DEFAULT 'link'
    CHECK (type IN ('link', 'social_bar', 'header', 'embed', 'product_card')),
  title TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '',             -- emoji (legacy pages use these)
  icon_url TEXT NOT NULL DEFAULT '',
  button_style TEXT NOT NULL DEFAULT '{}',   -- ButtonStyle
  animation_effect TEXT NOT NULL DEFAULT 'none',
  config TEXT NOT NULL DEFAULT '{}',         -- per-type extras (social links, product id, embed height)
  position_order INTEGER NOT NULL DEFAULT 0,
  clicks_count INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_litem_profile ON link_items(profile_id, position_order);

-- One row per profile per UTC day.
CREATE TABLE IF NOT EXISTS link_profile_stats (
  profile_id TEXT NOT NULL REFERENCES link_profiles(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                          -- YYYY-MM-DD
  views INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, day)
);

-- ── Copy legacy pages ──────────────────────────────────────────────────────
-- Legacy JSON booleans come back from json_extract as 1/0; missing → NULL.

INSERT OR IGNORE INTO link_profiles (
  id, slug, owner_id, name, description, avatar_url,
  avatar_style, title_effects, particles, bg_type, bg_image_url,
  bg_music, theme_colors, og_title, og_description, og_image_url,
  published, visibility, total_clicks, created_at, updated_at
)
SELECT
  id, slug, owner_id,
  COALESCE(json_extract(data, '$.title'), ''),
  COALESCE(json_extract(data, '$.description'), ''),
  COALESCE(json_extract(data, '$.avatarUrl'), ''),
  json_object(
    'borderColor', COALESCE(json_extract(data, '$.avatarBorderColor'), ''),
    'borderWidth', COALESCE(json_extract(data, '$.avatarBorderWidth'), 3),
    'borderStyle', COALESCE(json_extract(data, '$.avatarBorderStyle'), 'solid'),
    'shape', CASE WHEN json_extract(data, '$.avatarShape') IN ('circle', 'rounded', 'hexagon', 'square')
                  THEN json_extract(data, '$.avatarShape') ELSE 'circle' END,
    'glow', json(CASE WHEN json_extract(data, '$.avatarGlow') = 1 THEN 'true' ELSE 'false' END),
    'glowColor', COALESCE(json_extract(data, '$.avatarGlowColor'), ''),
    'glowEffect', 'static'
  ),
  json_object(
    'typewriter', json(CASE WHEN json_extract(data, '$.typingEffect') = 1 THEN 'true' ELSE 'false' END),
    'loop', json(CASE WHEN json_extract(data, '$.typingLoop') = 1 THEN 'true' ELSE 'false' END),
    'gradientFrom', COALESCE(json_extract(data, '$.titleGradientFrom'), ''),
    'gradientTo', COALESCE(json_extract(data, '$.titleGradientTo'), '')
  ),
  CASE WHEN json_extract(data, '$.particleMode') IN ('floating', 'snow', 'stars', 'bubbles')
       THEN json_extract(data, '$.particleMode') ELSE 'none' END,
  CASE WHEN COALESCE(json_extract(data, '$.themeBgImage'), '') <> '' THEN 'image' ELSE 'color' END,
  COALESCE(json_extract(data, '$.themeBgImage'), ''),
  json_object(
    'url', COALESCE(json_extract(data, '$.bgMusicUrl'), ''),
    'title', COALESCE(json_extract(data, '$.bgMusicTitle'), ''),
    'artist', COALESCE(json_extract(data, '$.bgMusicArtist'), ''),
    'coverUrl', COALESCE(json_extract(data, '$.bgMusicCoverUrl'), ''),
    'startTime', COALESCE(json_extract(data, '$.bgMusicStartTime'), 0),
    'autoplay', json(CASE WHEN json_extract(data, '$.bgMusicAutoPlay') = 0 THEN 'false' ELSE 'true' END)
  ),
  json_object(
    'primary', COALESCE(json_extract(data, '$.themeColor'), ''),
    'background', COALESCE(json_extract(data, '$.themeBg'), '')
  ),
  COALESCE(json_extract(data, '$.ogTitle'), ''),
  COALESCE(json_extract(data, '$.ogDescription'), ''),
  COALESCE(json_extract(data, '$.ogImage'), ''),
  published, 'public', total_clicks, created_at, updated_at
FROM (
  -- A malformed blob would make json_extract throw and abort the migration.
  SELECT id, slug, owner_id, published, total_clicks, created_at, updated_at,
         CASE WHEN json_valid(data) THEN data ELSE '{}' END AS data
  FROM link_pages
);

-- position_order = index in the legacy links array, which is also the key of
-- the legacy click_counts map.
INSERT OR IGNORE INTO link_items (
  id, profile_id, type, title, url, icon, icon_url, position_order, clicks_count, is_active, created_at, updated_at
)
SELECT
  lp.id || '_' || j.key, lp.id, 'link',
  COALESCE(json_extract(j.value, '$.title'), ''),
  COALESCE(json_extract(j.value, '$.url'), ''),
  COALESCE(json_extract(j.value, '$.icon'), ''),
  COALESCE(json_extract(j.value, '$.iconUrl'), ''),
  j.key,
  COALESCE(json_extract(CASE WHEN json_valid(lp.click_counts) THEN lp.click_counts ELSE '{}' END, '$."' || j.key || '"'), 0),
  CASE WHEN json_extract(j.value, '$.enabled') = 0 THEN 0 ELSE 1 END,
  lp.created_at, lp.updated_at
FROM link_pages lp,
     json_each(CASE WHEN json_valid(lp.data) AND json_type(lp.data, '$.links') = 'array' THEN lp.data ELSE '{"links":[]}' END, '$.links') j
WHERE j.type = 'object'  -- json_extract on a non-object element would throw
  AND lp.id IN (SELECT id FROM link_profiles);
