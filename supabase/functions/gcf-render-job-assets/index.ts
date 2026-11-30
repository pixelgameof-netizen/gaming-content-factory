import { createClient } from "npm:@supabase/supabase-js@2";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";

const BUCKET = "gcf-source-media";
const URL_TTL_SECONDS = 600;
const GITHUB_JWKS = createRemoteJWKSet(new URL("https://token.actions.githubusercontent.com/.well-known/jwks"));
const ALLOWED_REFS = new Set(["refs/heads/hardening/renderer-rights-validation", "refs/heads/main"]);
const REPOSITORY = "pixelgameof-netizen/gaming-content-factory";
const WORKFLOW_PATH = `${REPOSITORY}/.github/workflows/render-job.yml`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PUBGM_DISCLAIMER = 'Portions of the content provided here, including trademarks and copyrights and any other intellectual property rights, are owned or held by Proxima Beta Pte. Limited or its licensor(s) (“Proxima Beta Pte. Limited”) and all rights in and to the same are reserved by Proxima Beta Pte. Limited. This content is not official Proxima Beta Pte. Limited content and is not endorsed or approved by Proxima Beta Pte. Limited.';
const FORTNITE_DISCLAIMER = 'Partes de los materiales utilizados son marcas registradas y/o trabajos con derechos de autor de Epic Games, Inc. Todos los derechos reservados por Epic. Este material no es oficial y no está avalado por Epic.';

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store, max-age=0", Pragma: "no-cache" },
  });
}

const secretKeys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
const adminKey = secretKeys.default;
const supabaseUrl = Deno.env.get("SUPABASE_URL");
if (!adminKey || !supabaseUrl) {
  throw new Error("Required server-side environment configuration is missing");
}
const admin = createClient(supabaseUrl, adminKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const supplied = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!supplied) return json({ error: "Missing GitHub Actions identity token" }, 401);
  let identity;
  try {
    const verified = await jwtVerify(supplied, GITHUB_JWKS, {
      issuer: "https://token.actions.githubusercontent.com",
      audience: "gcf-render-job-assets",
    });
    identity = verified.payload;
  } catch {
    return json({ error: "Invalid GitHub Actions identity token" }, 401);
  }
  const expectedWorkflow = typeof identity.ref === "string" ? `${WORKFLOW_PATH}@${identity.ref}` : "";
  if (identity.repository !== REPOSITORY || String(identity.repository_id) !== "1465927071" ||
      String(identity.actor_id) !== "359316091" || typeof identity.ref !== "string" ||
      !ALLOWED_REFS.has(identity.ref) || identity.workflow_ref !== expectedWorkflow) {
    return json({ error: "GitHub Actions workflow identity is not authorized" }, 403);
  }

  let body: { job_id?: unknown; action?: unknown };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON body" }, 400); }
  let jobId: string;
  if (body.action === "claim_next" && body.job_id === undefined) {
    const { data: claimedRows, error: claimError } = await admin.rpc("gcf_claim_next_render_job");
    if (claimError) return json({ error: "Unable to claim the next render job" }, 500);
    const claimed = Array.isArray(claimedRows) ? claimedRows[0] : claimedRows;
    if (!claimed?.id) return json({ empty: true });
    jobId = claimed.id;
  } else if (typeof body.job_id === "string" && UUID_RE.test(body.job_id) && body.action === undefined) {
    const { data: claimedRows, error: claimError } = await admin.rpc("gcf_claim_render_job", {
      p_job_id: body.job_id,
    });
    if (claimError) return json({ error: "Unable to claim the requested render job" }, 500);
    const claimed = Array.isArray(claimedRows) ? claimedRows[0] : claimedRows;
    if (!claimed?.id) return json({ error: "Render job is already claimed, expired, or unavailable" }, 409);
    jobId = claimed.id;
  } else {
    return json({ error: "Provide a valid job_id or action: claim_next" }, 400);
  }

  const { data: jobRows, error: jobError } = await admin.rpc("gcf_get_render_job_for_worker", {
    p_job_id: jobId,
  });
  if (jobError) return json({ error: "Unable to load render job" }, 500);
  const job = Array.isArray(jobRows) ? jobRows[0] : jobRows;
  if (!job) return json({ error: "Render job not found" }, 404);
  if (job.status !== "queued" && job.status !== "preparing" && job.status !== "uploading") {
    return json({ error: "Render job is not available for asset handoff", status: job.status }, 409);
  }
  if (job.expires_at && Date.parse(job.expires_at) <= Date.now()) {
    return json({ error: "Render job expired" }, 410);
  }
  if (!["9:16", "16:9"].includes(job.aspect_ratio)) {
    return json({ error: "Unsupported output aspect ratio" }, 422);
  }

  const manifest = job.manifest as { assets?: unknown; narration_text?: unknown; caption_text?: unknown; kicker?: unknown; subhead?: unknown; chapters?: unknown; cta?: unknown; publisher_disclaimer?: unknown; visual_style?: unknown; voiceover_url?: unknown; display_game_title?: unknown; captions_srt?: unknown };
  if (!manifest || !Array.isArray(manifest.assets) || manifest.assets.length < 1 || manifest.assets.length > 20) {
    return json({ error: "Manifest must contain between 1 and 20 assets" }, 422);
  }
  const requested = manifest.assets as Array<{ asset_id?: unknown; file_name?: unknown; start_seconds?: unknown; duration_seconds?: unknown }>;
  const seenNames = new Set<string>();
  const ids: string[] = [];
  for (const item of requested) {
    if (!item || typeof item.asset_id !== "string" || !UUID_RE.test(item.asset_id) ||
        typeof item.file_name !== "string" || item.file_name.includes("/") || item.file_name.includes("\\") ||
        item.file_name === "." || item.file_name === ".." || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(item.file_name)) {
      return json({ error: "Invalid asset manifest entry" }, 422);
    }
    if (seenNames.has(item.file_name)) return json({ error: "Duplicate file name in manifest" }, 422);
    seenNames.add(item.file_name);
    ids.push(item.asset_id);
  }

  const { data: assets, error: assetsError } = await admin
    .from("media_assets")
    .select("id,owner_id,package_id,source_id,asset_role,storage_bucket,storage_path,mime_type,sha256,rights_status")
    .in("id", ids)
    .eq("owner_id", job.owner_id)
    .eq("package_id", job.package_id)
    .eq("rights_status", "approved");
  if (assetsError) return json({ error: "Unable to load render assets" }, 500);
  if (!assets || assets.length !== ids.length) {
    return json({ error: "One or more assets are missing, unapproved, or outside this package" }, 403);
  }

  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const sourceIds = [...new Set(assets.map((asset) => asset.source_id).filter(Boolean))] as string[];
  const { data: reviews, error: reviewsError } = sourceIds.length
    ? await admin.from("rights_reviews")
      .select("id,source_id,status,commercial_use,derivatives_allowed,redistribution_allowed,music_rights_verified,game_policy_verified,third_party_assets_verified,license_url,expires_at,reviewed_by,reviewed_at,created_at")
      .eq("owner_id", job.owner_id)
      .in("source_id", sourceIds)
      .order("created_at", { ascending: false })
    : { data: [], error: null };
  if (reviewsError) return json({ error: "Unable to load rights reviews" }, 500);
  const reviewBySource = new Map();
  for (const review of reviews ?? []) {
    if (!reviewBySource.has(review.source_id)) reviewBySource.set(review.source_id, review);
  }
  const { data: sources, error: sourcesError } = sourceIds.length
    ? await admin.from("sources").select("id,source_url,game_title").eq("owner_id", job.owner_id).in("id", sourceIds)
    : { data: [], error: null };
  if (sourcesError) return json({ error: "Unable to load source evidence" }, 500);
  const sourceById = new Map((sources ?? []).map((source) => [source.id, source]));

  let sceneCount = 0;
  let voiceCount = 0;
  const files: Array<{ file_name: string; role: string; mime_type: string | null; url: string; sha256: string | null; start_seconds?: number; duration_seconds?: number; rights: Record<string, unknown> }> = [];
  for (const item of requested) {
    const asset = byId.get(item.asset_id as string)!;
    const fileName = item.file_name as string;
    const role = asset.asset_role as string;

    let startSeconds: number | undefined;
    let durationSeconds: number | undefined;
    if (role === "gameplay" || role === "trailer") {
      if (!/^scene-\d{2,3}\.mp4$/.test(fileName) || !["video/mp4", "video/webm"].includes(asset.mime_type ?? "")) {
        return json({ error: "Gameplay/trailer sources must be MP4 or WebM and map to scene-NN.mp4 output files" }, 422);
      }
      if (item.start_seconds !== undefined) {
        if (typeof item.start_seconds !== "number" || !Number.isFinite(item.start_seconds) || item.start_seconds < 0 || item.start_seconds > 86400) {
          return json({ error: "Invalid start_seconds for gameplay source" }, 422);
        }
        startSeconds = item.start_seconds;
      }
      if (item.duration_seconds !== undefined) {
        if (typeof item.duration_seconds !== "number" || !Number.isFinite(item.duration_seconds) || item.duration_seconds < 2 || item.duration_seconds > 120) {
          return json({ error: "duration_seconds must be between 2 and 120 for gameplay source" }, 422);
        }
        durationSeconds = item.duration_seconds;
      }
      sceneCount++;
    } else if (role === "voiceover") {
      if (fileName !== "voiceover.wav" || !["audio/wav", "audio/x-wav"].includes(asset.mime_type ?? "")) {
        return json({ error: "Voiceover must be voiceover.wav with WAV audio MIME type" }, 422);
      }
      voiceCount++;
    } else if (role === "music") {
      if (fileName !== "music.wav" || !["audio/wav", "audio/x-wav"].includes(asset.mime_type ?? "")) {
        return json({ error: "Music must be music.wav with WAV audio MIME type" }, 422);
      }
    } else {
      return json({ error: `Unsupported render asset role: ${role}` }, 422);
    }

    if (typeof asset.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(asset.sha256)) {
      return json({ error: `Asset is missing a valid SHA-256: ${asset.id}` }, 422);
    }

    if (asset.storage_bucket !== BUCKET || typeof asset.storage_path !== "string" ||
        !asset.storage_path.startsWith(`${job.owner_id}/`) ||
        asset.storage_path.split("/").some((part: string) => part === ".." || part === ".")) {
      return json({ error: "Asset storage location is invalid" }, 403);
    }

    if ((role === "gameplay" || role === "trailer" || role === "music") && !asset.source_id) {
      return json({ error: "Source-backed media requires a rights review" }, 403);
    }
    if (asset.source_id) {
      const review = reviewBySource.get(asset.source_id);
      const ownerApproved = review?.status === "approved_by_owner" &&
        review.reviewed_by === job.owner_id && Boolean(review.reviewed_at);
      const policyCleared = review?.status === "approved_by_policy" &&
        review.reviewed_by === null && Boolean(review.reviewed_at);
      const commonApproved = (ownerApproved || policyCleared) &&
        review.commercial_use === true && review.derivatives_allowed === true &&
        review.redistribution_allowed === true && review.game_policy_verified === true &&
        review.third_party_assets_verified === true && review.music_rights_verified === true && Boolean(review.license_url) &&
        (!review.expires_at || Date.parse(review.expires_at) > Date.now());
      if (!commonApproved || (role === "music" && review?.music_rights_verified !== true)) {
        return json({ error: `Rights review incomplete for asset ${asset.id}` }, 403);
      }
      const sourceGame = String(sourceById.get(asset.source_id)?.game_title ?? "");
      const disclaimer = typeof manifest.publisher_disclaimer === "string" ? manifest.publisher_disclaimer.trim() : "";
      if (sourceGame === "PUBG MOBILE" && disclaimer !== PUBGM_DISCLAIMER) {
        return json({ error: "PUBG MOBILE assets require the exact official non-endorsement disclaimer in the opening of the video" }, 403);
      }
      if (sourceGame === "Fortnite" && disclaimer !== FORTNITE_DISCLAIMER) {
        return json({ error: "Fortnite assets require the exact Epic fan-content disclaimer" }, 403);
      }
      if (sourceGame === "NBA 2K27" || sourceGame === "Roblox") {
        const { data: writtenPermission, error: permissionError } = await admin.from("rights_evidence")
          .select("id").eq("rights_review_id", review.id).eq("evidence_type", "written_permission")
          .limit(1).maybeSingle();
        if (permissionError || !writtenPermission) {
          return json({ error: `${sourceGame} assets require recorded written publisher permission before rendering` }, 403);
        }
      }
    }

    const review = asset.source_id ? reviewBySource.get(asset.source_id) : null;
    const source = asset.source_id ? sourceById.get(asset.source_id) : null;
    const reviewerApproved = !asset.source_id || (review?.status === "approved_by_owner" && review?.reviewed_by === job.owner_id && Boolean(review?.reviewed_at));
    const rightsAutoCleared = Boolean(asset.source_id && review?.status === "approved_by_policy" && review?.reviewed_by === null && review?.reviewed_at);
    const rights: Record<string, unknown> = role === "voiceover" && !asset.source_id
      ? { status: "approved", rights_confirmed: true, reviewer_approved: true }
      : {
        status: "approved",
        commercial_use_confirmed: review?.commercial_use === true,
        publisher_policy_verified: review?.game_policy_verified === true,
        third_party_assets_verified: review?.third_party_assets_verified === true,
        music_rights_verified: review?.music_rights_verified === true,
        rights_confirmed: true,
        reviewer_approved: reviewerApproved,
        rights_auto_cleared: rightsAutoCleared,
        source_url: source?.source_url ?? "",
        license_url: review?.license_url ?? "",
      };
    const { data: signed, error: signError } = await admin.storage.from(BUCKET)
      .createSignedUrl(asset.storage_path, URL_TTL_SECONDS, { download: fileName });
    if (signError || !signed?.signedUrl) return json({ error: "Unable to sign a source asset" }, 502);
    files.push({ file_name: fileName, role, mime_type: asset.mime_type, url: signed.signedUrl, sha256: asset.sha256 ?? null, start_seconds: startSeconds, duration_seconds: durationSeconds, rights });
  }

  const { data: packageDetails, error: packageError } = await admin
    .from("content_packages")
    .select("game_title,topic")
    .eq("id", job.package_id)
    .eq("owner_id", job.owner_id)
    .maybeSingle();
  if (packageError) return json({ error: "Unable to load content package details" }, 500);

  const narrationText = typeof manifest.narration_text === "string" ? manifest.narration_text.trim() : "";
  const captionText = typeof manifest.caption_text === "string" ? manifest.caption_text.trim() : "";
  const voiceoverUrl = typeof manifest.voiceover_url === "string" ? manifest.voiceover_url.trim() : "";
  const captionsSrt = typeof manifest.captions_srt === "string" ? manifest.captions_srt.trim() : "";
  if (captionsSrt && (captionsSrt.length > 12000 || !/^1\r?\n\d{2}:\d{2}:\d{2},\d{3} --> /m.test(captionsSrt) || !captionsSrt.includes("-->"))) {
    return json({ error: "captions_srt must be a bounded, valid SRT document" }, 422);
  }
  if (voiceoverUrl) {
    try {
      const audioUrl = new URL(voiceoverUrl);
      if (audioUrl.protocol !== "https:" || audioUrl.hostname !== "resource2.heygen.ai" ||
          audioUrl.username || audioUrl.password || !/^\/text_to_speech\/[a-f0-9]{32}\/[a-f0-9]{32}\/id=[a-f0-9]{32}\.wav$/i.test(audioUrl.pathname) ||
          !audioUrl.searchParams.has("response-content-disposition")) {
        return json({ error: "voiceover_url must be a signed HeyGen speech WAV URL" }, 422);
      }
    } catch {
      return json({ error: "voiceover_url is not a valid URL" }, 422);
    }
    if (voiceCount !== 0 || narrationText.length < 80 || narrationText.length > 8000 ||
        captionText.length < 80 || captionText.length > 8000) {
      return json({ error: "External HeyGen preview audio requires matching narration/caption text and no uploaded voice asset" }, 422);
    }
  }
  if (sceneCount < 1 || voiceCount > 1 ||
      (voiceCount === 0 && (narrationText.length < 80 || narrationText.length > 8000)) ||
      (voiceCount === 1 && narrationText.length > 0) ||
      (voiceCount === 1 && (captionText.length < 80 || captionText.length > 8000))) {
    return json({ error: "A render requires gameplay and either one approved WAV voiceover or 80–8000 characters of narration text" }, 422);
  }
  return json({
    job_id: job.id,
    package_id: job.package_id,
    output_type: job.output_type,
    platform: job.platform,
    aspect_ratio: job.aspect_ratio,
    game_title: packageDetails?.game_title ?? null,
    display_game_title: typeof manifest.display_game_title === "string" ? manifest.display_game_title.trim().slice(0, 80) : packageDetails?.game_title ?? null,
    topic: packageDetails?.topic ?? null,
    kicker: typeof manifest.kicker === "string" ? manifest.kicker : null,
    subhead: typeof manifest.subhead === "string" ? manifest.subhead : null,
    chapters: Array.isArray(manifest.chapters) ? manifest.chapters.filter((item): item is string => typeof item === "string").slice(0, 20) : null,
    cta: typeof manifest.cta === "string" ? manifest.cta : null,
    publisher_disclaimer: typeof manifest.publisher_disclaimer === "string" ? manifest.publisher_disclaimer.slice(0, 1500) : null,
    visual_style: typeof manifest.visual_style === "string" ? manifest.visual_style : "pixel_game_impact",
    narration_text: narrationText || null,
    caption_text: captionText || null,
    voiceover_url: voiceoverUrl || null,
    voiceover_preview_only: Boolean(voiceoverUrl),
    captions_srt: captionsSrt || null,
    expires_in: URL_TTL_SECONDS,
    files,
  });
});
