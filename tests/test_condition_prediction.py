import os
import unittest
from unittest.mock import patch


with patch.dict(os.environ, {"FLASK_SECRET_KEY": "test-condition-model-secret-key-1234567890"}):
    from server import app


class ConditionPredictionTests(unittest.TestCase):
    def setUp(self):
        self.client = app.test_client()
        csrf_response = self.client.get("/api/auth/csrf")
        self.csrf_token = csrf_response.get_json()["csrf_token"]
        self.sample = {
            "Blood_glucose": 107.38,
            "HbA1C": 4.93,
            "Systolic_BP": 109.25,
            "Diastolic_BP": 74.1,
            "LDL": 129.2,
            "HDL": 52.11,
            "Triglycerides": 68.84,
            "Haemoglobin": 10.17,
            "MCV": 61.54,
        }

    def test_predicts_supplied_condition_label(self):
        response = self.client.post(
            "/api/predict-condition",
            json=self.sample,
            headers={"X-CSRF-Token": self.csrf_token},
        )

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["prediction"], "Anemia")
        self.assertEqual(payload["target"], "Condition")
        self.assertIn("not a medical diagnosis", payload["notice"])

    def test_serves_advanced_model_diagnostics(self):
        response = self.client.get("/api/model-metrics")

        self.assertEqual(response.status_code, 200)
        payload = response.get_json()
        self.assertEqual(payload["target"], "Condition")
        self.assertEqual(payload["cross_validation"]["folds"], 5)
        self.assertEqual(len(payload["confusion_matrix"]), len(payload["confusion_matrix_labels"]))
        self.assertIn("not a diagnosis", payload["clinical_use"].lower())

    def test_rejects_missing_or_non_numeric_features(self):
        missing_feature = dict(self.sample)
        missing_feature.pop("MCV")
        response = self.client.post(
            "/api/predict-condition",
            json=missing_feature,
            headers={"X-CSRF-Token": self.csrf_token},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("MCV", response.get_json()["error"])

        invalid_feature = dict(self.sample)
        invalid_feature["MCV"] = "unknown"
        response = self.client.post(
            "/api/predict-condition",
            json=invalid_feature,
            headers={"X-CSRF-Token": self.csrf_token},
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("MCV", response.get_json()["error"])

    def test_serves_dataset_for_the_dashboard(self):
        response = self.client.get("/health_markers_cleaned.csv.csv")

        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Blood_glucose,HbA1C", response.data[:100])
        response.close()


if __name__ == "__main__":
    unittest.main()
