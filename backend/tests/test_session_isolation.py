"""Tests for anonymous session workspace isolation and temporary retention cleanup."""

from __future__ import annotations

import importlib
import json
import os
import sys
import tempfile
import time
import types
import unittest
from pathlib import Path
from unittest.mock import MagicMock

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _make_minimal_pdf_bytes(text: str) -> bytes:
    """Create a valid single-page PDF containing the given plain ASCII text."""
    safe = text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
    stream = f"BT\n/F1 12 Tf\n72 720 Td\n({safe}) Tj\nET\n".encode("latin-1")

    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        (
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n"
        ),
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        (
            f"5 0 obj\n<< /Length {len(stream)} >>\nstream\n".encode("latin-1")
            + stream
            + b"endstream\nendobj\n"
        ),
    ]

    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for obj in objects:
        offsets.append(len(pdf))
        pdf.extend(obj)

    xref_pos = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode("latin-1"))
    pdf.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        pdf.extend(f"{off:010d} 00000 n \n".encode("latin-1"))

    pdf.extend(
        (
            f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n"
        ).encode("latin-1")
    )
    return bytes(pdf)


class SessionIsolationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls._tmpdir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        tmp_path = Path(cls._tmpdir.name)
        cls._chroma_dir = tmp_path / "chroma_db"
        cls._session_dir = tmp_path / "session_docs"

        os.environ["CHROMA_DB_PATH"] = str(cls._chroma_dir)
        os.environ["SESSION_DOCS_DIR"] = str(cls._session_dir)
        os.environ["GROQ_API_KEY"] = "test-groq-key"
        os.environ["GEMINI_API_KEY"] = "test-gemini-key"

        # Import or reload modules so test temp paths take effect
        import ingest
        importlib.reload(ingest)
        from services import session_service, document_retrieval_service, gemini_live_service
        importlib.reload(session_service)
        importlib.reload(document_retrieval_service)
        importlib.reload(gemini_live_service)
        import main
        importlib.reload(main)

        cls.ingest = ingest
        cls.session_service = session_service
        cls.retrieval = document_retrieval_service
        cls.main = main

        from fastapi.testclient import TestClient

        cls.client = TestClient(main.app)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.client.close()
        cls.ingest.client = None
        cls._tmpdir.cleanup()

    def setUp(self) -> None:
        # Stub Groq completions to echo the retrieved prompt context cleanly
        def fake_create(**kwargs):
            content = kwargs["messages"][0]["content"]
            msg = MagicMock()
            msg.content = f"ECHO_ANSWER::{content}"
            choice = MagicMock()
            choice.message = msg
            resp = MagicMock()
            resp.choices = [choice]
            return resp

        self.main.ai = types.SimpleNamespace(
            chat=types.SimpleNamespace(
                completions=types.SimpleNamespace(create=fake_create)
            )
        )

    def test_two_independent_sessions_isolated_end_to_end(self) -> None:
        from fastapi.testclient import TestClient

        sid_a = "sessionA111111111111111111111111"
        sid_b = "sessionB222222222222222222222222"
        headers_a = {"X-Session-Id": sid_a}
        headers_b = {"X-Session-Id": sid_b}

        client_anon = TestClient(self.main.app)
        client_a = TestClient(self.main.app)
        client_b = TestClient(self.main.app)

        # 1. Both new sessions start with empty workspaces (no legacy leak)
        r_empty_no_header = client_anon.get("/")
        self.assertEqual(r_empty_no_header.status_code, 200)
        self.assertIsNone(r_empty_no_header.json()["active_file"])
        self.assertEqual(r_empty_no_header.json()["pieces"], 0)

        r_empty_a = client_a.get("/", headers=headers_a)
        self.assertEqual(r_empty_a.json()["documents"], [])

        # 2. Session A uploads PDF A ("shared.pdf")
        pdf_a = _make_minimal_pdf_bytes("Secret Note A: Quantum Tigers live in Stockholm.")
        up_a = client_a.post(
            "/upload",
            headers=headers_a,
            files={"file": ("shared.pdf", pdf_a, "application/pdf")},
        )
        self.assertEqual(up_a.status_code, 200)
        doc_id_a = up_a.json()["doc_id"]
        self.assertIsNotNone(doc_id_a)
        self.assertEqual(up_a.json()["filename"], "shared.pdf")

        # 3. Session B still starts with an empty workspace!
        r_b_before = client_b.get("/", headers=headers_b)
        self.assertIsNone(r_b_before.json()["active_file"])
        self.assertEqual(r_b_before.json()["pieces"], 0)
        self.assertEqual(r_b_before.json()["documents"], [])
        voice_b_before = client_b.get("/voice/status", headers=headers_b)
        self.assertFalse(voice_b_before.json()["ready"])

        # 4. Session B uploads PDF B with the SAME filename ("shared.pdf")
        pdf_b = _make_minimal_pdf_bytes("Secret Note B: Solar Penguins dance in Antarctica.")
        up_b = client_b.post(
            "/upload",
            headers=headers_b,
            files={"file": ("shared.pdf", pdf_b, "application/pdf")},
        )
        self.assertEqual(up_b.status_code, 200)
        doc_id_b = up_b.json()["doc_id"]
        self.assertIsNotNone(doc_id_b)
        self.assertNotEqual(doc_id_a, doc_id_b)

        # 5. Cross-session access checks (listing, preview, select, delete)
        docs_a = client_a.get("/documents", headers=headers_a).json()["documents"]
        docs_b = client_b.get("/documents", headers=headers_b).json()["documents"]
        self.assertEqual([d["doc_id"] for d in docs_a], [doc_id_a])
        self.assertEqual([d["doc_id"] for d in docs_b], [doc_id_b])

        self.assertEqual(
            client_a.get(f"/documents/{doc_id_b}/preview", headers=headers_a).status_code,
            404,
        )
        self.assertEqual(
            client_b.get(f"/documents/{doc_id_a}/preview", headers=headers_b).status_code,
            404,
        )
        self.assertEqual(
            client_a.get(f"/documents/{doc_id_a}/preview", headers=headers_a).status_code,
            200,
        )
        self.assertEqual(
            client_a.post(f"/documents/{doc_id_b}/select", headers=headers_a).status_code,
            404,
        )
        self.assertEqual(
            client_b.delete(f"/documents/{doc_id_a}", headers=headers_b).status_code,
            404,
        )

        # 6. Q&A and Voice RAG retrieval remain strictly isolated
        ask_a = client_a.post(
            "/ask",
            headers=headers_a,
            json={"question": "What animals are mentioned?"},
        )
        self.assertEqual(ask_a.status_code, 200)
        self.assertIn("Quantum Tigers", ask_a.json()["answer"])
        self.assertNotIn("Solar Penguins", ask_a.json()["answer"])

        ask_b = client_b.post(
            "/ask",
            headers=headers_b,
            json={"question": "What animals are mentioned?"},
        )
        self.assertEqual(ask_b.status_code, 200)
        self.assertIn("Solar Penguins", ask_b.json()["answer"])
        self.assertNotIn("Quantum Tigers", ask_b.json()["answer"])

        rag_a = self.retrieval.retrieve_document_chunks("animals", session_id=sid_a)
        rag_b = self.retrieval.retrieve_document_chunks("animals", session_id=sid_b)
        self.assertTrue(any("Quantum Tigers" in c["text"] for c in rag_a["chunks"]))
        self.assertFalse(any("Solar Penguins" in c["text"] for c in rag_a["chunks"]))
        self.assertTrue(any("Solar Penguins" in c["text"] for c in rag_b["chunks"]))
        self.assertFalse(any("Quantum Tigers" in c["text"] for c in rag_b["chunks"]))

        # Voice status reflects each session's own doc_id
        voice_a = client_a.get("/voice/status", headers=headers_a).json()
        voice_b = client_b.get("/voice/status", headers=headers_b).json()
        self.assertEqual(voice_a["active_doc_id"], doc_id_a)
        self.assertEqual(voice_b["active_doc_id"], doc_id_b)

        # 7. Chat history isolation + refresh persistence
        hist_a = client_a.get("/chat/history", headers=headers_a).json()["messages"]
        hist_b = client_b.get("/chat/history", headers=headers_b).json()["messages"]
        self.assertTrue(any("Quantum Tigers" in m["text"] for m in hist_a))
        self.assertFalse(any("Solar Penguins" in m["text"] for m in hist_a))
        self.assertTrue(any("Solar Penguins" in m["text"] for m in hist_b))
        self.assertFalse(any("Quantum Tigers" in m["text"] for m in hist_b))

        # 8. Deleting Session A's PDF must NOT affect Session B's workspace
        del_a = client_a.delete(f"/documents/{doc_id_a}", headers=headers_a)
        self.assertEqual(del_a.status_code, 200)
        self.assertIsNone(del_a.json()["active_doc_id"])
        self.assertEqual(del_a.json()["documents"], [])

        b_after = client_b.get("/", headers=headers_b).json()
        self.assertEqual(b_after["active_doc_id"], doc_id_b)
        self.assertEqual(b_after["active_file"], "shared.pdf")
        self.assertEqual(client_b.get(f"/documents/{doc_id_b}/preview", headers=headers_b).status_code, 200)

        client_anon.close()
        client_a.close()
        client_b.close()

    def test_abandoned_session_cleanup(self) -> None:
        sid_old = "sessionOld3333333333333333333333"
        sid_fresh = "sessionFresh44444444444444444444"

        pdf = _make_minimal_pdf_bytes("Retention policy test document.")
        up_old = self.client.post(
            "/upload",
            headers={"X-Session-Id": sid_old},
            files={"file": ("old.pdf", pdf, "application/pdf")},
        )
        up_fresh = self.client.post(
            "/upload",
            headers={"X-Session-Id": sid_fresh},
            files={"file": ("fresh.pdf", pdf, "application/pdf")},
        )
        self.assertEqual(up_old.status_code, 200)
        self.assertEqual(up_fresh.status_code, 200)

        # Backdate sid_old's last_active_at by 2 hours
        ws_old = self._session_dir / sid_old / "workspace.json"
        data = json.loads(ws_old.read_text(encoding="utf-8"))
        data["last_active_at"] = time.time() - 7200
        ws_old.write_text(json.dumps(data), encoding="utf-8")

        removed = self.session_service.cleanup_expired_sessions(ttl_seconds=3600)
        self.assertIn(sid_old, removed)
        self.assertNotIn(sid_fresh, removed)

        self.assertFalse((self._session_dir / sid_old).exists())
        self.assertTrue((self._session_dir / sid_fresh).exists())

        old_col_name = self.ingest.session_collection_name(sid_old)
        existing_cols = [c.name for c in self.ingest.client.list_collections()]
        self.assertNotIn(old_col_name, existing_cols)

        fresh_summary = self.client.get("/", headers={"X-Session-Id": sid_fresh}).json()
        self.assertEqual(fresh_summary["active_file"], "fresh.pdf")


if __name__ == "__main__":
    unittest.main()
