export interface YouTubeTabMetadata {
  kind: "video" | "short" | "playlist";
  videoId: string | null;
  playlistId: string | null;
  timestampSeconds: number | null;
  formattedTimestamp: string | null;
  cleanTitle: string;
  resumeUrl: string;
}

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{6,32}$/;
const PLAYLIST_ID_PATTERN = /^[A-Za-z0-9_-]{10,64}$/;

export function formatVideoTimestamp(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function parseTimestampParam(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (/^\d+s?$/.test(trimmed)) {
    const val = Number.parseInt(trimmed.replace(/s$/, ""), 10);
    return Number.isSafeInteger(val) && val >= 0 && val <= 86_400 * 7 ? val : null;
  }
  const hmsMatch = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(trimmed);
  if (!hmsMatch) return null;
  const hours = hmsMatch[1] ? Number.parseInt(hmsMatch[1], 10) : 0;
  const mins = hmsMatch[2] ? Number.parseInt(hmsMatch[2], 10) : 0;
  const secs = hmsMatch[3] ? Number.parseInt(hmsMatch[3], 10) : 0;
  if (hours === 0 && mins === 0 && secs === 0) return null;
  const total = hours * 3600 + mins * 60 + secs;
  return Number.isSafeInteger(total) && total <= 86_400 * 7 ? total : null;
}

function cleanYouTubeTitle(rawTitle: string): string {
  return rawTitle
    .replace(/^\(\d+\)\s+/, "")
    .replace(/\s+-\s+YouTube$/i, "")
    .trim();
}

export function extractYouTubeTabMetadata(
  rawUrl: string,
  rawTitle: string,
): YouTubeTabMetadata | undefined {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }

  const host = parsed.hostname.toLowerCase();
  const isYouTubeDomain =
    host === "youtube.com" ||
    host === "www.youtube.com" ||
    host === "m.youtube.com" ||
    host === "music.youtube.com" ||
    host === "youtu.be";

  if (!isYouTubeDomain) {
    return undefined;
  }

  let videoId: string | null = null;
  let playlistId: string | null = null;
  let kind: YouTubeTabMetadata["kind"] | null = null;

  const listCandidate = parsed.searchParams.get("list");
  if (listCandidate && PLAYLIST_ID_PATTERN.test(listCandidate)) {
    playlistId = listCandidate;
  }

  if (host === "youtu.be") {
    const seg = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    if (YOUTUBE_ID_PATTERN.test(seg)) {
      videoId = seg;
      kind = "video";
    }
  } else if (parsed.pathname === "/watch") {
    const v = parsed.searchParams.get("v") ?? "";
    if (YOUTUBE_ID_PATTERN.test(v)) {
      videoId = v;
      kind = "video";
    }
  } else if (parsed.pathname.startsWith("/shorts/")) {
    const seg = parsed.pathname.split("/").filter(Boolean)[1] ?? "";
    if (YOUTUBE_ID_PATTERN.test(seg)) {
      videoId = seg;
      kind = "short";
    }
  } else if (parsed.pathname === "/playlist" && playlistId) {
    kind = "playlist";
  }

  if (!kind) {
    return undefined;
  }

  const timestampSeconds =
    parseTimestampParam(parsed.searchParams.get("t")) ??
    parseTimestampParam(parsed.searchParams.get("start"));

  const resume = new URL(
    kind === "playlist"
      ? "https://www.youtube.com/playlist"
      : kind === "short" && videoId
        ? `https://www.youtube.com/shorts/${videoId}`
        : "https://www.youtube.com/watch",
  );
  if (kind === "video" && videoId) {
    resume.searchParams.set("v", videoId);
  }
  if (playlistId) {
    resume.searchParams.set("list", playlistId);
  }
  if (timestampSeconds !== null && timestampSeconds > 0 && kind === "video") {
    resume.searchParams.set("t", `${timestampSeconds}s`);
  }

  return {
    kind,
    videoId,
    playlistId,
    timestampSeconds,
    formattedTimestamp:
      timestampSeconds !== null ? formatVideoTimestamp(timestampSeconds) : null,
    cleanTitle: cleanYouTubeTitle(rawTitle) || "YouTube",
    resumeUrl: resume.toString(),
  };
}
