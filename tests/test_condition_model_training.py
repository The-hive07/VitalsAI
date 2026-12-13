import csv
import json
import tempfile
import unittest
from pathlib import Path

from train_condition_model import FEATURE_COLUMNS, TARGET_COLUMN, stratified_group_holdout, train_model


class ConditionModelTrainingTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.input_path = Path(self.temp_dir.name) / "condition_labels.csv"
        self.model_path = Path(self.temp_dir.name) / "condition_classifier.joblib"
        self.metrics_path = Path(self.temp_dir.name) / "condition_metrics.json"
        self.features, self.labels = self.write_dataset()

    def write_dataset(self):
        labels = ("Anemia", "Diabetes", "Fit", "High_Cholesterol", "Hypertension")
        features = []
        targets = []
        with self.input_path.open("w", newline="", encoding="utf-8") as file:
            writer = csv.DictWriter(file, fieldnames=[*FEATURE_COLUMNS, TARGET_COLUMN])
            writer.writeheader()
            for class_index, label in enumerate(labels):
                for sample_index in range(10):
                    values = [
                        class_index * 100 + sample_index * (feature_index + 1) + feature_index / 100
                        for feature_index in range(len(FEATURE_COLUMNS))
                    ]
                    features.append(values)
                    targets.append(label)
                    writer.writerow({
                        **dict(zip(FEATURE_COLUMNS, values)),
                        TARGET_COLUMN: label,
                    })
        return features, targets

    def test_group_holdout_keeps_identical_profiles_together(self):
        features = [*self.features, self.features[0], self.features[10]]
        labels = [*self.labels, self.labels[0], self.labels[10]]

        train_indices, test_indices, groups = stratified_group_holdout(features, labels)

        self.assertFalse({groups[index] for index in train_indices} & {groups[index] for index in test_indices})

    def test_group_holdout_rejects_conflicting_labels_for_same_profile(self):
        features = [*self.features, self.features[0]]
        labels = [*self.labels, "Diabetes"]

        with self.assertRaisesRegex(ValueError, "conflicting Condition labels"):
            stratified_group_holdout(features, labels)

    def test_training_saves_cross_validated_holdout_metrics(self):
        metrics = train_model(self.input_path, self.model_path, self.metrics_path)
        saved_metrics = json.loads(self.metrics_path.read_text(encoding="utf-8"))

        self.assertTrue(self.model_path.is_file())
        self.assertEqual(metrics["cross_validation"]["folds"], 5)
        self.assertEqual(metrics["cross_validation"]["search_iterations"], 8)
        self.assertIn("Identical biomarker profiles", metrics["validation_method"])
        self.assertEqual(metrics["test_rows"], 10)
        self.assertEqual(saved_metrics["per_class"].keys(), set(self.labels))


if __name__ == "__main__":
    unittest.main()
