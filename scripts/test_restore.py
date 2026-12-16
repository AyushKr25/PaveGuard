"""Offline restore tests. Use python scripts/test_restore.py."""
import hashlib
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import restore


class RestoreTests(unittest.TestCase):
    def test_wrong_key_type_never_gets_published(self):
        secret = "sb_" + "secret_" + "s" * 40
        public = "sb_" + "publishable_" + "p" * 40
        self.assertFalse(restore.key_matches(secret, "sb_publishable_", "anon"))
        self.assertFalse(restore.key_matches(public, "sb_secret_", "service_role"))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "frontend").mkdir()
            (root / "ai-service").mkdir()
            with patch.object(restore, "ROOT", root), patch("builtins.input", return_value="https://" + "x" * 20 + ".supabase.co"):
                with patch("getpass.getpass", side_effect=[public, secret]):
                    restore.configure()
                front = (root / "frontend/.env.local").read_text()
                ai = (root / "ai-service/.env").read_text()
                self.assertNotIn(secret, ai)
                self.assertTrue(all(secret not in s for s in front.splitlines() if s.startswith("NEXT_PUBLIC_")))
                self.assertIn("SUPABASE_SERVICE_ROLE_KEY=" + secret, front)
                self.assertIn(ai.splitlines()[0], front.splitlines())
                with self.assertRaises(SystemExit):
                    restore.configure()

    def test_corrupt_download_rejected_and_existing_files_preserved(self):
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "ai-service/models/demo.onnx"
            good = b"demo"
            def response(data):
                stream = io.BytesIO(data)
                stream.status = 200
                stream.url = "https://example.org/model"
                return stream
            exports = {"demo.onnx": (len(good), hashlib.sha256(good).hexdigest())}
            with patch.object(restore, "ROOT", Path(tmp)), patch.object(restore, "EXPORTS", exports):
                with patch("urllib.request.urlopen", side_effect=[response(b"oops"), response(good)]) as request:
                    with self.assertRaises(SystemExit):
                        restore.restore_model("demo.onnx")
                    self.assertFalse(target.exists())
                    restore.restore_model("demo.onnx")
                    restore.restore_model("demo.onnx")
                    self.assertEqual(target.read_bytes(), good)
                    target.write_bytes(b"local")
                    with self.assertRaises(SystemExit):
                        restore.restore_model("demo.onnx")
                    self.assertEqual(target.read_bytes(), b"local")
                    self.assertEqual(request.call_count, 2)


if __name__ == "__main__":
    unittest.main()
