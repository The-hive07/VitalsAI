from __future__ import annotations

import argparse
import csv
import json
import math
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import joblib
import sklearn
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.metrics import accuracy_score, balanced_accuracy_score, classification_report, confusion_matrix, f1_score
from sklearn.model_selection import RandomizedSearchCV, StratifiedGroupKFold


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
CV_FOLDS = 5
SEARCH_ITERATIONS = 8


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


def stratified_group_holdout(
    features: list[list[float]],
    labels: list[str],
) -> tuple[list[int], list[int], list[int]]:
    if not features or len(features) != len(labels):
        raise ValueError("Features and labels must contain the same non-zero number of rows.")

    profile_groups: dict[tuple[float, ...], int] = {}
    group_labels: defaultdict[int, set[str]] = defaultdict(set)
    groups: list[int] = []
    for row, label in zip(features, labels):
        profile = tuple(row)
        group = profile_groups.setdefault(profile, len(profile_groups))
        groups.append(group)
        group_labels[group].add(label)

    if any(len(grouped_labels) > 1 for grouped_labels in group_labels.values()):
        raise ValueError("Identical biomarker profiles have conflicting Condition labels.")

    class_groups: defaultdict[str, set[int]] = defaultdict(set)
    for group, label in zip(groups, labels):
        class_groups[label].add(group)
    if min(len(class_groups[label]) for label in set(labels)) < CV_FOLDS + 1:
        raise ValueError(
            f"Each Condition class must have at least {CV_FOLDS + 1} unique biomarker "
            "profiles for a grouped holdout plus cross-validation."
        )

    splitter = StratifiedGroupKFold(
        n_splits=CV_FOLDS,
        shuffle=True,
        random_state=RANDOM_STATE,
    )
    train_indices, test_indices = next(splitter.split(features, labels, groups))
    return train_indices.tolist(), test_indices.tolist(), groups


def train_model(input_path: Path, model_path: Path, metrics_path: Path) -> dict[str, Any]:
    features, labels = load_dataset(input_path)
    class_counts = Counter(labels)
    all_labels = sorted(class_counts)
    train_indices, test_indices, groups = stratified_group_holdout(features, labels)
    x_train = [features[index] for index in train_indices]
    x_test = [features[index] for index in test_indices]
    y_train = [labels[index] for index in train_indices]
    y_test = [labels[index] for index in test_indices]
    train_groups = [groups[index] for index in train_indices]

    model_search = RandomizedSearchCV(
        estimator=ExtraTreesClassifier(
            class_weight="balanced",
            random_state=RANDOM_STATE,
            n_jobs=-1,
        ),
        param_distributions={
            "n_estimators": [100, 200, 300],
            "max_features": ["sqrt", 0.75, 1.0],
            "min_samples_leaf": [1, 2, 4],
            "max_depth": [None, 20, 40],
        },
        n_iter=SEARCH_ITERATIONS,
        scoring="balanced_accuracy",
        cv=StratifiedGroupKFold(
            n_splits=CV_FOLDS,
            shuffle=True,
            random_state=RANDOM_STATE + 1,
        ),
        n_jobs=1,
        random_state=RANDOM_STATE,
        refit=True,
        return_train_score=False,
    )
    model_search.fit(x_train, y_train, groups=train_groups)
    model = model_search.best_estimator_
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
    training_majority_label = Counter(y_train).most_common(1)[0][0]
    test_majority_baseline_accuracy = sum(
        label == training_majority_label for label in y_test
    ) / len(y_test)
    metrics: dict[str, Any] = {
        "task": "Predict the dataset-supplied Condition label from the nine biomarker columns.",
        "clinical_use": "Not a diagnosis, medical decision tool, or heart-disease predictor.",
        "evaluation_limitations": (
            "Evaluation uses a held-out fold from the same CSV, which has no patient IDs "
            "for person-level grouping. Supplied labels may be derived from biomarker values, "
            "so strong performance measures label reproduction only and is not independent "
            "or clinical validation."
        ),
        "dataset_rows": len(labels),
        "unique_biomarker_profiles": len(set(groups)),
        "train_rows": len(y_train),
        "test_rows": len(y_test),
        "random_state": RANDOM_STATE,
        "stratified_test_split": len(y_test) / len(labels),
        "validation_method": (
            "One 5-fold stratified grouped holdout fold; hyperparameters selected with "
            "5-fold stratified grouped cross-validation on the training partition. "
            "Identical biomarker profiles are kept in the same fold."
        ),
        "cross_validation": {
            "folds": CV_FOLDS,
            "search_iterations": SEARCH_ITERATIONS,
            "selection_metric": "balanced_accuracy",
            "best_balanced_accuracy_mean": float(model_search.best_score_),
            "best_balanced_accuracy_std": float(
                model_search.cv_results_["std_test_score"][model_search.best_index_]
            ),
        },
        "class_counts": dict(sorted(class_counts.items())),
        "test_class_counts": dict(sorted(test_counts.items())),
        "majority_class_baseline_accuracy": max(class_counts.values()) / len(labels),
        "test_majority_class_baseline_accuracy": test_majority_baseline_accuracy,
        "accuracy": float(accuracy_score(y_test, predictions)),
        "balanced_accuracy": float(balanced_accuracy_score(y_test, predictions)),
        "macro_f1": float(f1_score(y_test, predictions, labels=all_labels, average="macro")),
        "per_class": per_class,
        "confusion_matrix_labels": all_labels,
        "confusion_matrix": confusion_matrix(y_test, predictions, labels=all_labels).tolist(),
        "features": list(FEATURE_COLUMNS),
        "target": TARGET_COLUMN,
        "model": "ExtraTreesClassifier",
        "model_selection": "RandomizedSearchCV",
        "best_parameters": model_search.best_params_,
        "scikit_learn_version": sklearn.__version__,
    }

    model.fit(features, labels)
    model_path.parent.mkdir(parents=True, exist_ok=True)
    metrics_path.parent.mkdir(parents=True, exist_ok=True)
    joblib.dump(
        {
            "model": model,
            "feature_columns": FEATURE_COLUMNS,
            "target_column": TARGET_COLUMN,
            "class_labels": all_labels,
            "clinical_use": metrics["clinical_use"],
            "evaluation_limitations": metrics["evaluation_limitations"],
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
        help="Path for cross-validation and held-out evaluation metrics.",
    )
    args = parser.parse_args()

    metrics = train_model(args.input, args.model_output, args.metrics_output)
    print(json.dumps(metrics, indent=2))
    print(f"\nSaved model: {args.model_output}")
    print(f"Saved metrics: {args.metrics_output}")


if __name__ == "__main__":
    main()
