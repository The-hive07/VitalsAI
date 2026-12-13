import io
import json
import os
import unittest
from unittest.mock import patch
from urllib.error import URLError


with patch.dict(os.environ, {"FLASK_SECRET_KEY": "test-ollama-assistant-secret-key-1234567890"}):
    from server import app, limiter


class OllamaAssistantTests(unittest.TestCase):
    def setUp(self):
        limiter.reset()
        self.client = app.test_client()
        csrf_response = self.client.get("/api/auth/csrf")
        self.csrf_token = csrf_response.get_json()["csrf_token"]
        self.headers = {"X-CSRF-Token": self.csrf_token}

    def test_sends_only_current_message_and_language_to_local_model(self):
        ollama_response = io.BytesIO(
            json.dumps({"message": {"content": "General heart-health information."}}).encode("utf-8")
        )
        with patch.dict(os.environ, {"OLLAMA_MODEL": "qwen2.5:3b"}), patch(
            "server.urlopen", return_value=ollama_response
        ) as urlopen:
            response = self.client.post(
                "/api/assistant/ollama",
                json={"message": "Explain LDL in English.", "language": "en"},
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["reply"], "General heart-health information.")
        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, "http://127.0.0.1:11434/api/chat")
        request_body = json.loads(request.data)
        self.assertEqual(request_body["model"], "qwen2.5:3b")
        self.assertEqual(len(request_body["messages"]), 2)
        self.assertEqual(request_body["messages"][1]["content"], "Explain LDL in English.")
        self.assertIn("warm, calm, professional tone", request_body["messages"][0]["content"])
        self.assertIn("practical questions to discuss with a clinician", request_body["messages"][0]["content"])
        self.assertIn("Reply entirely in clear, plain English", request_body["messages"][0]["content"])
        self.assertIn("Do not include Hindi or Hinglish", request_body["messages"][0]["content"])

    def test_requests_hindi_in_devanagari(self):
        ollama_response = io.BytesIO(
            json.dumps({"message": {"content": "सामान्य स्वास्थ्य जानकारी।"}}).encode("utf-8")
        )
        with patch("server.urlopen", return_value=ollama_response) as urlopen:
            response = self.client.post(
                "/api/assistant/ollama",
                json={"message": "एलडीएल क्या है?", "language": "hi"},
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["reply"], "सामान्य स्वास्थ्य जानकारी।")
        request_body = json.loads(urlopen.call_args.args[0].data)
        self.assertIn("Reply entirely in clear Hindi using Devanagari script", request_body["messages"][0]["content"])
        self.assertIn("do not use Hinglish or switch to English", request_body["messages"][0]["content"])
        self.assertEqual(request_body["messages"][1]["content"], "एलडीएल क्या है?")

    def test_rejects_invalid_language_without_calling_ollama(self):
        with patch("server.urlopen") as urlopen:
            response = self.client.post(
                "/api/assistant/ollama",
                json={"message": "Hello", "language": []},
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 400)
        urlopen.assert_not_called()

    def test_keeps_personal_risk_questions_out_of_ollama(self):
        with patch("server.urlopen") as urlopen:
            response = self.client.post(
                "/api/assistant/ollama",
                json={"message": "What is my risk of heart disease?", "language": "en"},
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 400)
        self.assertIn("local safety-aware assistant", response.get_json()["error"])
        urlopen.assert_not_called()

    def test_keeps_medication_changes_out_of_ollama(self):
        with patch("server.urlopen") as urlopen:
            response = self.client.post(
                "/api/assistant/ollama",
                json={"message": "Should I take aspirin?", "language": "en"},
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 400)
        urlopen.assert_not_called()

    def test_keeps_personal_biomarker_questions_out_of_ollama(self):
        with patch("server.urlopen") as urlopen:
            response = self.client.post(
                "/api/assistant/ollama",
                json={"message": "My LDL is 190; what does it mean?", "language": "en"},
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 400)
        urlopen.assert_not_called()

    def test_keeps_hindi_emergency_and_personal_questions_out_of_ollama(self):
        for message in ("सीने में दर्द हो रहा है", "मेरा LDL 190 है, इसका क्या मतलब है?"):
            with self.subTest(message=message), patch("server.urlopen") as urlopen:
                response = self.client.post(
                    "/api/assistant/ollama",
                    json={"message": message, "language": "hi"},
                    headers=self.headers,
                )

            self.assertEqual(response.status_code, 400)
            urlopen.assert_not_called()

    def test_returns_explicit_error_when_local_ollama_is_unavailable(self):
        with patch("server.urlopen", side_effect=URLError("connection refused")):
            response = self.client.post(
                "/api/assistant/ollama",
                json={"message": "Explain LDL.", "language": "auto"},
                headers=self.headers,
            )

        self.assertEqual(response.status_code, 503)
        self.assertIn("Could not reach local Ollama", response.get_json()["error"])


if __name__ == "__main__":
    unittest.main()
