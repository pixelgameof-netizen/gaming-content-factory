import pathlib
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
ASSETS_WORKER = ROOT / "supabase" / "functions" / "gcf-render-job-assets" / "index.ts"
RENDER_WORKFLOW = ROOT / ".github" / "workflows" / "render-job.yml"
RENDERER = ROOT / "render" / "render_generic.sh"


class PublisherPolicyRenderGateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.worker = ASSETS_WORKER.read_text(encoding="utf-8")
        cls.workflow = RENDER_WORKFLOW.read_text(encoding="utf-8")
        cls.renderer = RENDERER.read_text(encoding="utf-8")

    def test_pubg_mobile_requires_the_exact_disclaimer(self):
        self.assertIn("PUBGM_DISCLAIMER", self.worker)
        self.assertIn('sourceGame === "PUBG MOBILE" && disclaimer !== PUBGM_DISCLAIMER', self.worker)
        self.assertIn("not official Proxima Beta Pte. Limited content", self.worker)
        self.assertIn("not endorsed or approved by Proxima Beta Pte. Limited", self.worker)

    def test_fortnite_requires_the_exact_fan_content_disclaimer(self):
        self.assertIn("FORTNITE_DISCLAIMER", self.worker)
        self.assertIn('sourceGame === "Fortnite" && disclaimer !== FORTNITE_DISCLAIMER', self.worker)
        self.assertIn("no está avalado por Epic", self.worker)

    def test_2k_and_roblox_require_written_permission(self):
        self.assertIn('sourceGame === "NBA 2K27" || sourceGame === "Roblox"', self.worker)
        self.assertIn('"written_permission"', self.worker)
        self.assertIn("require recorded written publisher permission before rendering", self.worker)

    def test_source_backed_assets_require_owner_review_or_policy_clearance(self):
        self.assertIn('review?.status === "approved_by_owner"', self.worker)
        self.assertIn('review?.status === "approved_by_policy"', self.worker)
        self.assertIn("review.reviewed_by === job.owner_id", self.worker)
        self.assertIn("review.reviewed_by === null", self.worker)
        self.assertIn("rights_auto_cleared: rightsAutoCleared", self.worker)
        self.assertIn("rights_auto_cleared", self.renderer)
        self.assertIn('review_ok = a.get("reviewer_approved") is True or a.get("rights_auto_cleared") is True', self.renderer)
        for required in (
            "review.commercial_use === true",
            "review.derivatives_allowed === true",
            "review.redistribution_allowed === true",
            "review.game_policy_verified === true",
            "review.third_party_assets_verified === true",
            "review.music_rights_verified === true",
            "Boolean(review.reviewed_at)",
        ):
            with self.subTest(required=required):
                self.assertIn(required, self.worker)

    def test_render_worker_accepts_validated_provider_word_timed_srt(self):
        self.assertIn("captions_srt?: unknown", self.worker)
        self.assertIn("const captionsSrt", self.worker)
        self.assertIn("captions_srt: captionsSrt || null", self.worker)
        self.assertIn("jq -er '.captions_srt' \"$RESPONSE_FILE\" > \"$ROOT/captions.srt\"", self.workflow)
        self.assertIn("Validated", self.workflow)
        self.assertIn("Voice transcript differs too much", (ROOT / "render" / "align_voiceover_captions.py").read_text(encoding="utf-8"))

    def test_render_worker_accepts_only_signed_heygen_preview_voiceover_urls(self):
        self.assertIn('audioUrl.hostname !== "resource2.heygen.ai"', self.worker)
        self.assertIn('text_to_speech', self.worker)
        self.assertIn('voiceover_preview_only: Boolean(voiceoverUrl)', self.worker)
        self.assertIn('curl --fail --silent --show-error --location --max-time 120 "$VOICEOVER_URL"', self.workflow)

    def test_render_worker_passes_bounded_scene_trim_ranges(self):
        self.assertIn("start_seconds?: unknown; duration_seconds?: unknown", self.worker)
        self.assertIn("item.start_seconds < 0", self.worker)
        self.assertIn("item.duration_seconds > 120", self.worker)
        self.assertIn('TRIM_ARGS+=( -ss "$START_SECONDS" )', self.workflow)
        self.assertIn('DURATION_ARGS+=( -t "$DURATION_SECONDS" )', self.workflow)

    def test_pubg_disclaimer_is_readable_and_does_not_overlap_dialogue_captions(self):
        self.assertIn('width=78', self.renderer)
        self.assertIn('publisher-disclaimer-line-', self.renderer)
        self.assertIn('LEGAL_LINE_COUNT', self.renderer)
        self.assertIn('fontsize=18', self.renderer)
        self.assertIn("y=350:w=972:h=220", self.renderer)
        self.assertIn("enable='lt(t,3.5)'", self.renderer)
        self.assertNotIn("y=1500:w=972:h=330", self.renderer)

    def test_manifest_can_override_generic_package_game_title(self):
        self.assertIn('manifest.display_game_title', self.worker)
        self.assertIn("display_game_title", self.worker)
        self.assertIn(".display_game_title // .game_title", self.workflow)

    def test_disclaimer_is_passed_into_visual_profile_and_renderer(self):
        self.assertIn(".publisher_disclaimer // empty", self.workflow)
        self.assertIn("--arg publisher_disclaimer", self.workflow)
        self.assertIn("p.get(\"publisher_disclaimer\")", self.renderer)
        self.assertIn("publisher-disclaimer.txt", self.renderer)
        self.assertIn("drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:textfile=$VISUAL_DIR/publisher-disclaimer.txt", self.renderer)


if __name__ == "__main__":
    unittest.main(verbosity=2)
