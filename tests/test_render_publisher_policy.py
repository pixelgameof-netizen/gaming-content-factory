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

    def test_disclaimer_is_passed_into_visual_profile_and_renderer(self):
        self.assertIn(".publisher_disclaimer // empty", self.workflow)
        self.assertIn("--arg publisher_disclaimer", self.workflow)
        self.assertIn("p.get(\"publisher_disclaimer\")", self.renderer)
        self.assertIn("publisher-disclaimer.txt", self.renderer)
        self.assertIn("drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:textfile=$VISUAL_DIR/publisher-disclaimer.txt", self.renderer)


if __name__ == "__main__":
    unittest.main(verbosity=2)
