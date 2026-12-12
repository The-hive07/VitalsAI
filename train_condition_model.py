from __future__ import annotations

import argparse
import csv
import json
import math
from collections import Counter
from pathlib import Path
from typing import Any

import joblib
import sklearn
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.metrics import accuracy_score, balanced_accuracy_score, classification_report, confusion_matrix, f1_score
from sklearn.model_selection import train_test_split


FEATURE_COLUMNS = (
    "Blood_glucose",
    "HbA1C",
    "Systolic_BP",
    "Diastolic_BP",
    "LDL",
    "HDL",
    "Triglycerides",
    "Haemoglobin",
    "MCV",
)
TARGET_COLUMN = "Condition"
RANDOM_STATE = 42


def load_dataset(path: Path) -> tuple[list[list[float]], list[str]]:
    features: list[list[float]] = []
    labels: list[str] = []
    required_columns = set(FEATURE_COLUMNS) | {TARGET_COLUMN}

    with path.open(newline="", encoding="utf-8-sig") as csv_file:
        reader = csv.DictReader(csv_file)
        if not reader.fieldnames:
            raise ValueError("The CSV must include a header row.")
        if len(reader.fieldnames) != len(set(reader.fieldnames)):
            raise ValueError("The CSV contains duplicate column names.")
        missing_columns = required_columns.difference(reader.fieldnames)
        if missing_columns:
            raise ValueError(
                "The CSV is missing required columns: "
                + ", ".join(sorted(missing_columns))
            )

        for row_number, row in enumerate(reader, start=2):
            if None in row:
                raise ValueError(f"CSV row {row_number} has more values than the header.")
            label = (row.get(TARGET_COLUMN) or "").strip()
            if not label:
                raise ValueError(f"CSV row {row_number} has an empty {TARGET_COLUMN} label.")

            values: list[float] = []
            for column in FEATURE_COLUMNS:
                raw_value = (row.get(column) or "").strip().replace(",", "")
                if not raw_value:
                    raise ValueError(f"CSV row {row_number} has an empty {column} value.")
                try:
                    value = float(raw_value)
                except ValueError as error:
                    raise ValueError(
                        f"CSV row {row_number} has an invalid number in {column}."
                    ) from error
                if not math.isfinite(value):
                    raise ValueError(
                        f"CSV row {row_number} has a non-finite number in {column}."
                    )
                values.append(value)

            features.append(values)
            labels.append(label)

    if not labels:
        raise ValueError("The CSV contains no data rows.")
    if min(Counter(labels).values()) < 2:
        raise ValueError("Each Condition class must have at least two rows for a stratified split.")
    return features, labels


def train_model(input_path: Path, model_path: Path, metrics_path: Path) -> dict[str, Any]:
    features, labels = load_dataset(input_path)
    class_counts = Counter(labels)
    all_labels = sorted(class_counts)
    x_train, x_test, y_train, y_test = train_test_split(
        features,
        labels,
        test_size=0.2,
        random_state=RANDOM_STATE,
        stratify=labels,
    )

    model = ExtraTreesClassifier(
        n_estimators=300,
        min_samples_leaf=2,
        class_weight="balanced",
        random_state=RANDOM_STATE,
        n_jobs=-1,
    )
    model.fit(x_train, y_train)
    predictions = model.predict(x_test)

    report = classification_report(
        y_test,
        predictions,
        labels=all_labels,
        output_dict=True,
        zero_division=0,
    )
    per_class = {
        label: {
            "precision": report[label]["precision"],
            "recall": report[label]["recall"],
            "f1": report[label]["f1-score"],
            "support": int(report[label]["support"]),
        }
        for label in all_labels
    }
    test_counts = Counter(y_test)
    metrics: dict[str, Any] = {
        "task": "Predict the dataset-supplied Condition label from the nine biomarker columns.",
        "clinical_use": "Not a diagnosis, medical decision tool, or heart-disease predictor.",
        "evaluation_limitations": (
            "The held-out rows come from this same CSV. The supplied labels may be derived "
            "from marker ranges, so these metrics are not independent or clinical validation."
        ),
        "dataset_rows": len(labels),
        "train_rows": len(y_train),
        "test_rows": len(y_test),
        "random_state": RANDOM_STATE,
        "stratified_test_split": 0.2,
        "class_counts": dict(sorted(class_counts.items())),
        "test_class_counts": dict(sorted(test_counts.items())),
        "majority_class_baseline_accuracy": max(class_counts.values()) / len(labels),
        "accuracy": accuracy_score(y_test, predictions),
        "balanced_accuracy": balanced_accuracy_score(y_test, predictions),
        "macro_f1": f1_score(y_test, predictions, labels=all_labels, average="macro"),
        "per_class": per_class,
        "confusion_matrix_labels": all_labels,
        "confusion_matrix": confusion_matrix(y_test, predictions, labels=all_labels).tolist(),
        "features": list(FEATURE_COLUMNS),
        "target": TARGET_COLUMN,
        "model": "ExtraTreesClassifier",
        "scikit_learn_version": sklearn.__version__,
    }

    model_path.parent.mkdir(parents=True, exist_ok=True)
    metrics_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(
        {
            "model": model,
            "feature_columns": FEATURE_COLUMNS,
            "target_column": TARGET_COLUMN,
            "class_labels": all_labels,
            "clinical_use": metrics["clinical_use"],
        },
        model_path,
    )
    metrics_path.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    return metrics


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Train and evaluate an offline classifier for the supplied Condition labels."
    )
    parser.add_argument("--input", type=Path, required=True, help="Path to the health-markers CSV.")
    parser.add_argument(
        "--model-output",
        type=Path,
        default=Path("model_artifacts/condition_classifier.joblib"),
        help="Path for the trained model bundle.",
    )
    parser.add_argument(
        "--metrics-output",
        type=Path,
        default=Path("model_artifacts/condition_classifier_metrics.json"),
        help="Path for held-out evaluation metrics.",
    )
    args = parser.parse_args()

    metrics = train_model(args.input, args.model_output, args.metrics_output)
    print(json.dumps(metrics, indent=2))
    print(f"\nSaved model: {args.model_output}")
    print(f"Saved metrics: {args.metrics_output}")


if __name__ == "__main__":
    main()
